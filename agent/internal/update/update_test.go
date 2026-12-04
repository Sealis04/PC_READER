package update

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/sealis04/pc_reader/agent/internal/api"
	"github.com/sealis04/pc_reader/agent/internal/contract"
	"github.com/sealis04/pc_reader/agent/internal/payload"
)

func TestNewerComparesSemverIgnoringBuildMetadata(t *testing.T) {
	cases := []struct {
		available, running string
		want               bool
	}{
		{"0.3.0", "0.2.0+abc1234", true},
		{"0.3.0", "0.3.0+abc1234", false},
		{"0.3.0", "0.3.0", false},
		{"0.10.0", "0.9.9", true},
		{"1.0.0", "0.99.0", true},
		{"0.2.9", "0.3.0", false},
		{"0.3.0", "0.1.0-dev", true}, // a development build counts as older
		{"0.3.0", "", true},
		{"junk", "0.1.0", false},
		{"0.3", "0.1.0", false},
	}
	for _, c := range cases {
		if got := Newer(c.available, c.running); got != c.want {
			t.Errorf("Newer(%q, %q) = %v, want %v", c.available, c.running, got, c.want)
		}
	}
}

func TestValid(t *testing.T) {
	good := payload.UpdateAvailable{Version: "0.3.0", Size: 10, SHA256: strings.Repeat("a", 64)}
	if !Valid(good) {
		t.Fatal("good update rejected")
	}
	for _, bad := range []payload.UpdateAvailable{
		{Version: "0.3.0+x", Size: 10, SHA256: good.SHA256},
		{Version: "0.3.0", Size: 0, SHA256: good.SHA256},
		{Version: "0.3.0", Size: MaxSize + 1, SHA256: good.SHA256},
		{Version: "0.3.0", Size: 10, SHA256: strings.Repeat("A", 64)},
		{Version: "v0.3.0", Size: 10, SHA256: good.SHA256},
	} {
		if Valid(bad) {
			t.Errorf("Valid(%+v) = true", bad)
		}
	}
}

func setupBytes() []byte { return append([]byte("MZ"), []byte(strings.Repeat("setup", 30000))...) }

func shaHex(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

// fakeServer serves body for the update download and records the request it got.
func fakeServer(t *testing.T, body []byte, headerSHA string, status int) (*httptest.Server, *payload.UpdateDownload, *string) {
	t.Helper()
	var got payload.UpdateDownload
	var auth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/api/agent/update/download" {
			http.NotFound(w, r)
			return
		}
		auth = r.Header.Get("Authorization")
		_ = json.NewDecoder(r.Body).Decode(&got)
		if err := contract.Validate("update-download", got); err != nil {
			t.Errorf("request breaks the contract: %v", err)
		}
		if status != http.StatusOK {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(status)
			_, _ = w.Write([]byte(`{"error":"wrong_pin","message":"That PIN is not the current IT PIN"}`))
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("X-Content-SHA256", headerSHA)
		_, _ = w.Write(body)
	}))
	t.Cleanup(srv.Close)
	return srv, &got, &auth
}

func TestDownloadChecksSizeAndHashAndRemovesOldSetups(t *testing.T) {
	body := setupBytes()
	want := payload.UpdateAvailable{Version: "0.3.0", Size: int64(len(body)), SHA256: shaHex(body)}
	srv, got, auth := fakeServer(t, body, want.SHA256, http.StatusOK)
	dir := t.TempDir()
	old := filepath.Join(dir, FileName("0.2.5"))
	_ = os.WriteFile(old, []byte("MZold"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, FileName("0.3.0")+".part"), []byte("MZ"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "notes.txt"), []byte("keep"), 0o644)

	var last int64
	d := &Downloader{BaseURL: srv.URL, Token: "tok", Dir: dir, Progress: func(done, total int64) {
		if total != want.Size || done < last {
			t.Errorf("progress %d/%d after %d", done, total, last)
		}
		last = done
	}}
	path, err := d.Download(context.Background(), want, "483920")
	if err != nil {
		t.Fatal(err)
	}
	if path != filepath.Join(dir, "PC_READER-setup-0.3.0.exe") {
		t.Fatalf("path = %s", path)
	}
	data, _ := os.ReadFile(path)
	if shaHex(data) != want.SHA256 || last != want.Size {
		t.Fatalf("file hash or progress wrong (progress %d)", last)
	}
	if got.Version != "0.3.0" || got.PIN != "483920" || *auth != "Bearer tok" {
		t.Fatalf("request = %+v auth=%q", *got, *auth)
	}
	entries, _ := os.ReadDir(dir)
	var names []string
	for _, e := range entries {
		names = append(names, e.Name())
	}
	if strings.Join(names, ",") != "PC_READER-setup-0.3.0.exe,notes.txt" {
		t.Fatalf("dir = %v (older setups and partial files should be gone)", names)
	}
}

func TestDownloadDeletesAFileWithTheWrongHash(t *testing.T) {
	body := setupBytes()
	want := payload.UpdateAvailable{Version: "0.3.0", Size: int64(len(body)), SHA256: shaHex(append([]byte("x"), body[1:]...))}
	// The server's header agrees with the announcement but the bytes do not (corruption on the way).
	srv, _, _ := fakeServer(t, body, want.SHA256, http.StatusOK)
	dir := t.TempDir()
	_, err := (&Downloader{BaseURL: srv.URL, Token: "tok", Dir: dir}).Download(context.Background(), want, "483920")
	if !errors.Is(err, ErrFileCheck) {
		t.Fatalf("err = %v, want ErrFileCheck", err)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("left %d files behind", len(entries))
	}
}

func TestDownloadRejectsTheWrongSize(t *testing.T) {
	body := setupBytes()
	for name, size := range map[string]int64{"announced larger": int64(len(body)) + 10, "announced smaller": int64(len(body)) - 10} {
		t.Run(name, func(t *testing.T) {
			want := payload.UpdateAvailable{Version: "0.3.0", Size: size, SHA256: shaHex(body)}
			srv, _, _ := fakeServer(t, body, "", http.StatusOK)
			dir := t.TempDir()
			_, err := (&Downloader{BaseURL: srv.URL, Token: "tok", Dir: dir}).Download(context.Background(), want, "483920")
			if !errors.Is(err, ErrFileCheck) {
				t.Fatalf("err = %v, want ErrFileCheck", err)
			}
			if entries, _ := os.ReadDir(dir); len(entries) != 0 {
				t.Fatalf("left %d files behind", len(entries))
			}
		})
	}
}

func TestDownloadRejectsAHeaderForAnotherFile(t *testing.T) {
	body := setupBytes()
	want := payload.UpdateAvailable{Version: "0.3.0", Size: int64(len(body)), SHA256: shaHex(body)}
	srv, _, _ := fakeServer(t, body, strings.Repeat("b", 64), http.StatusOK)
	if _, err := (&Downloader{BaseURL: srv.URL, Token: "tok", Dir: t.TempDir()}).Download(context.Background(), want, "483920"); !errors.Is(err, ErrFileCheck) {
		t.Fatalf("err = %v", err)
	}
}

func TestDownloadReturnsServerRefusals(t *testing.T) {
	want := payload.UpdateAvailable{Version: "0.3.0", Size: 10, SHA256: strings.Repeat("a", 64)}
	srv, _, _ := fakeServer(t, nil, "", http.StatusForbidden)
	_, err := (&Downloader{BaseURL: srv.URL, Token: "tok", Dir: t.TempDir()}).Download(context.Background(), want, "000000")
	var apiErr *api.Error
	if !errors.As(err, &apiErr) || apiErr.Status != 403 || apiErr.Code != "wrong_pin" {
		t.Fatalf("err = %v", err)
	}
	srv401, _, _ := fakeServer(t, nil, "", http.StatusUnauthorized)
	if _, err := (&Downloader{BaseURL: srv401.URL, Token: "tok", Dir: t.TempDir()}).Download(context.Background(), want, "000000"); !errors.Is(err, api.ErrUnauthorized) {
		t.Fatalf("401 err = %v", err)
	}
	if _, err := (&Downloader{BaseURL: "http://127.0.0.1:1", Token: "tok", Dir: t.TempDir()}).Download(context.Background(), want, "000000"); err == nil || !strings.Contains(err.Error(), "cannot reach") {
		t.Fatalf("offline err = %v", err)
	}
}

func TestRunIsWindowsOnly(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("would start a real setup")
	}
	if err := Run("x.exe"); !errors.Is(err, ErrNotSupported) {
		t.Fatalf("Run = %v", err)
	}
}

func TestDirUsesPCReaderHome(t *testing.T) {
	t.Setenv("PCREADER_HOME", "/tmp/pcr")
	if d, _ := Dir(); d != filepath.Join("/tmp/pcr", "updates") {
		t.Fatalf("Dir = %s", d)
	}
	t.Setenv("PCREADER_HOME", "")
	t.Setenv("LOCALAPPDATA", "/tmp/local")
	if d, _ := Dir(); d != filepath.Join("/tmp/local", "PCReader", "updates") {
		t.Fatalf("Dir = %s", d)
	}
}
