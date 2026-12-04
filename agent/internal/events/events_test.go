package events

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/sealis04/pc_reader/agent/internal/api"
	"github.com/sealis04/pc_reader/agent/internal/contract"
	"github.com/sealis04/pc_reader/agent/internal/payload"
)

func creds(url string) func() (string, string, error) {
	return func() (string, string, error) { return url, "tok", nil }
}

func noSleep(_ context.Context, _ time.Duration) error { return nil }

func TestReceivesHelloAndRequestsAndSendsTokenAndVersion(t *testing.T) {
	var gotAuth, gotVersion, gotAccept string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth, gotVersion, gotAccept = r.Header.Get("Authorization"), r.URL.Query().Get("agent_version"), r.Header.Get("Accept")
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "event: hello\ndata: {\"heartbeat_seconds\":25}\n\n")
		fmt.Fprint(w, ": heartbeat\n\n")
		fmt.Fprint(w, "event: request\ndata: {\"id\":\"r1\",\"type\":\"scan_now\",\"created_at\":\"2026-10-19T08:00:00Z\"}\n\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	defer srv.Close()

	ctx, cancel := context.WithCancel(context.Background())
	got := make(chan payload.PendingRequest, 1)
	var opened atomic.Int32
	c := &Client{Credentials: creds(srv.URL), Version: "0.3.0+x y", OnOpen: func() { opened.Add(1) },
		OnRequest: func(r payload.PendingRequest) { got <- r; cancel() }}
	if err := c.Run(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("Run = %v", err)
	}
	r := <-got
	if r.ID != "r1" || r.Type != "scan_now" {
		t.Fatalf("request = %+v", r)
	}
	if gotAuth != "Bearer tok" || gotVersion != "0.3.0+x y" || gotAccept != "text/event-stream" || opened.Load() != 1 {
		t.Fatalf("auth=%q version=%q accept=%q opened=%d", gotAuth, gotVersion, gotAccept, opened.Load())
	}
}

func TestReconnectsWithBackoffSequence(t *testing.T) {
	var attempts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer srv.Close()

	ctx, cancel := context.WithCancel(context.Background())
	var mu sync.Mutex
	var waits []time.Duration
	c := &Client{Credentials: creds(srv.URL), Sleep: func(_ context.Context, d time.Duration) error {
		mu.Lock()
		defer mu.Unlock()
		waits = append(waits, d)
		if len(waits) == 6 {
			cancel()
			return ctx.Err()
		}
		return nil
	}}
	_ = c.Run(ctx)
	want := []time.Duration{time.Second, 5 * time.Second, 15 * time.Second, 60 * time.Second, 60 * time.Second, 60 * time.Second}
	for i := range want {
		if waits[i] != want[i] {
			t.Fatalf("waits = %v, want %v", waits, want)
		}
	}
	if attempts.Load() != 6 {
		t.Fatalf("attempts = %d", attempts.Load())
	}
}

func TestBackoffResetsAfterAHealthyConnection(t *testing.T) {
	var n atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if n.Add(1) <= 2 { // two failures, then a stream that ends
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		fmt.Fprint(w, "event: hello\ndata: {\"heartbeat_seconds\":25}\n\n")
	}))
	defer srv.Close()

	// The clock jumps two minutes on every reading, so the third connection counts as healthy.
	var tick atomic.Int64
	now := func() time.Time { return time.Unix(0, 0).Add(time.Duration(tick.Add(1)) * 2 * time.Minute) }
	ctx, cancel := context.WithCancel(context.Background())
	var waits []time.Duration
	c := &Client{Credentials: creds(srv.URL), Now: now, Sleep: func(_ context.Context, d time.Duration) error {
		waits = append(waits, d)
		if len(waits) == 4 {
			cancel()
			return ctx.Err()
		}
		return nil
	}}
	_ = c.Run(ctx)
	// fail(1s), fail(5s), healthy stream ends -> reset (1s), next attempt is healthy again -> 1s.
	want := []time.Duration{time.Second, 5 * time.Second, time.Second, time.Second}
	for i := range want {
		if waits[i] != want[i] {
			t.Fatalf("waits = %v, want %v", waits, want)
		}
	}
}

func TestUnauthorizedStopsAndAsksForReregistration(t *testing.T) {
	var attempts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer srv.Close()
	var closedErr error
	c := &Client{Credentials: creds(srv.URL), Sleep: noSleep, OnClosed: func(_ bool, err error) { closedErr = err }}
	err := c.Run(context.Background())
	if !errors.Is(err, ErrReregister) || !errors.Is(closedErr, api.ErrUnauthorized) || attempts.Load() != 1 {
		t.Fatalf("err=%v closed=%v attempts=%d", err, closedErr, attempts.Load())
	}
}

func TestSilentStreamIsDroppedAndReconnected(t *testing.T) {
	var n atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n.Add(1)
		fmt.Fprint(w, "event: hello\ndata: {\"heartbeat_seconds\":25}\n\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done() // never sends another byte
	}))
	defer srv.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	c := &Client{Credentials: creds(srv.URL), IdleTimeout: 100 * time.Millisecond, Sleep: noSleep,
		OnClosed: func(bool, error) {
			if n.Load() >= 2 {
				cancel()
			}
		}}
	done := make(chan error, 1)
	go func() { done <- c.Run(ctx) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("silent stream was not dropped")
	}
	if n.Load() < 2 {
		t.Fatalf("connections = %d, want a reconnect", n.Load())
	}
}

func TestStatusCallbacksOpenAndClosed(t *testing.T) {
	var n atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if n.Add(1) == 1 {
			fmt.Fprint(w, "event: hello\ndata: {\"heartbeat_seconds\":25}\n\n")
			return // ends: the server closed the stream
		}
		w.WriteHeader(500)
	}))
	defer srv.Close()
	ctx, cancel := context.WithCancel(context.Background())
	var log []string
	c := &Client{Credentials: creds(srv.URL), Sleep: noSleep,
		OnConnecting: func() { log = append(log, "connecting") },
		OnOpen:       func() { log = append(log, "open") },
		OnClosed: func(was bool, err error) {
			log = append(log, fmt.Sprintf("closed(open=%v)", was))
			if len(log) >= 6 {
				cancel()
			}
		}}
	_ = c.Run(ctx)
	want := []string{"connecting", "open", "closed(open=true)", "connecting", "closed(open=false)", "connecting"}
	for i, w := range want {
		if i >= len(log) || log[i] != w {
			t.Fatalf("log = %v, want prefix %v", log, want)
		}
	}
}

func TestRecoveryKeyAndServerMovedEvents(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "event: hello\ndata: {\"heartbeat_seconds\":25}\n\n")
		fmt.Fprint(w, "event: recovery_key\ndata: {\"version\":3,\"hash\":{\"algorithm\":\"pbkdf2-sha256\",\"iterations\":600000,\"salt\":\"c2FtcGxlLXNhbHQtMDAwMQ==\",\"hash\":\"ntHNGDoOzP38OmWPb4WpLQntbNx55wljwV10e/M8uDY=\"}}\n\n")
		fmt.Fprint(w, "event: server_moved\ndata: {\"move_id\":\"7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d\",\"url\":\"http://pcreader.office.local:3000\"}\n\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	defer srv.Close()

	ctx, cancel := context.WithCancel(context.Background())
	var key payload.RecoveryKey
	c := &Client{Credentials: creds(srv.URL),
		OnRecoveryKey: func(k payload.RecoveryKey) { key = k },
		OnServerMoved: func(m payload.ServerMoved) {
			if m.MoveID == "" || m.URL != "http://pcreader.office.local:3000" {
				t.Errorf("move %+v", m)
			}
			cancel()
		}}
	_ = c.Run(ctx)
	if key.Version != 3 || !strings.Contains(string(key.Hash), "pbkdf2-sha256") {
		t.Fatalf("key %+v", key)
	}
}

func TestUnreadableRecoveryKeyEndsTheConnection(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "event: hello\ndata: {\"heartbeat_seconds\":25}\n\nevent: recovery_key\ndata: {\"version\":0}\n\n")
	}))
	defer srv.Close()
	ctx, cancel := context.WithCancel(context.Background())
	var closedErr error
	c := &Client{Credentials: creds(srv.URL), Sleep: noSleep,
		OnRecoveryKey: func(payload.RecoveryKey) { t.Error("bad key delivered") },
		OnClosed:      func(_ bool, err error) { closedErr = err; cancel() }}
	_ = c.Run(ctx)
	if closedErr == nil || !strings.Contains(closedErr.Error(), "unreadable") {
		t.Fatalf("closed with %v", closedErr)
	}
}

func TestDesktopQueryNamesClientAndOS(t *testing.T) {
	queries := make(chan map[string]any, 2)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := map[string]any{}
		for k := range r.URL.Query() {
			q[k] = r.URL.Query().Get(k)
		}
		queries <- q
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer srv.Close()

	for _, c := range []*Client{
		{Credentials: creds(srv.URL), Version: "0.3.0", Desktop: true, OS: "windows"},
		{Credentials: creds(srv.URL), Version: "0.2.0+abc1234"},
	} {
		ctx, cancel := context.WithCancel(context.Background())
		c.Sleep = func(context.Context, time.Duration) error { cancel(); return ctx.Err() }
		_ = c.Run(ctx)
	}
	desktop, cli := <-queries, <-queries
	if desktop["client"] != "desktop" || desktop["os"] != "windows" || desktop["agent_version"] != "0.3.0" {
		t.Fatalf("desktop query = %v", desktop)
	}
	if _, ok := cli["client"]; ok || cli["os"] != nil || cli["agent_version"] != "0.2.0+abc1234" {
		t.Fatalf("cli query = %v", cli)
	}
	for _, q := range []map[string]any{desktop, cli} {
		if err := contract.Validate("events-request", q); err != nil {
			t.Fatalf("query %v breaks the contract: %v", q, err)
		}
	}
}

func TestUpdateTypesMatchTheContract(t *testing.T) {
	ev := payload.UpdateAvailable{Version: "0.3.0", Size: 9437184, SHA256: strings.Repeat("ab", 32)}
	if err := contract.Validate("events-message", map[string]any{"event": "update_available", "data": ev}); err != nil {
		t.Fatalf("update_available: %v", err)
	}
	if err := contract.Validate("update-download", payload.UpdateDownload{Version: "0.3.0", PIN: "483920"}); err != nil {
		t.Fatalf("update-download: %v", err)
	}
	if err := contract.Validate("update-download", payload.UpdateDownload{Version: "0.3.0"}); err == nil {
		t.Fatal("update-download without a PIN passed")
	}
}

func TestUpdateAvailableEvent(t *testing.T) {
	fixture, err := os.ReadFile(contract.Fixture("events/update-available.json"))
	if err != nil {
		t.Fatal(err)
	}
	var msg struct {
		Data any `json:"data"`
	}
	if err := json.Unmarshal(fixture, &msg); err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(msg.Data) // one line, as the server sends it
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "event: hello\ndata: {\"heartbeat_seconds\":25}\n\n")
		fmt.Fprintf(w, "event: update_available\ndata: %s\n\n", data)
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}))
	defer srv.Close()

	ctx, cancel := context.WithCancel(context.Background())
	var got payload.UpdateAvailable
	c := &Client{Credentials: creds(srv.URL), Sleep: noSleep, OnUpdateAvailable: func(u payload.UpdateAvailable) { got = u; cancel() },
		OnClosed: func(_ bool, err error) { t.Errorf("closed: %v", err); cancel() }}
	_ = c.Run(ctx)
	if got.Version != "0.3.0" || got.Size != 9437184 || len(got.SHA256) != 64 {
		t.Fatalf("update = %+v", got)
	}
}

func TestUnreadableUpdateEndsTheConnection(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "event: hello\ndata: {\"heartbeat_seconds\":25}\n\nevent: update_available\ndata: {\"version\":\"0.3.0\",\"size\":0}\n\n")
	}))
	defer srv.Close()
	ctx, cancel := context.WithCancel(context.Background())
	var closedErr error
	c := &Client{Credentials: creds(srv.URL), Sleep: noSleep,
		OnUpdateAvailable: func(payload.UpdateAvailable) { t.Error("bad update delivered") },
		OnClosed:          func(_ bool, err error) { closedErr = err; cancel() }}
	_ = c.Run(ctx)
	if closedErr == nil || !strings.Contains(closedErr.Error(), "unreadable") {
		t.Fatalf("closed with %v", closedErr)
	}
}
