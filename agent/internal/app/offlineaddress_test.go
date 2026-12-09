package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/sealis04/pc_reader/agent/internal/config"
	"github.com/sealis04/pc_reader/agent/internal/contract"
	"github.com/sealis04/pc_reader/agent/internal/payload"
)

// The fixture proof (made by the server's code) matches ours for the sample token.
func TestAddressProofFixture(t *testing.T) {
	var req payload.AddressProofRequest
	var res payload.AddressProofResponse
	for path, v := range map[string]any{"address-proof/request.json": &req, "address-proof/response.json": &res} {
		b, err := os.ReadFile(contract.Fixture(path))
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(b, v); err != nil {
			t.Fatal(err)
		}
	}
	sum := sha256.Sum256([]byte("pcr_SAMPLE-token-for-address-proof"))
	if got := AddressProof(hex.EncodeToString(sum[:]), req.DeviceID, req.Nonce); got != res.Proof {
		t.Fatalf("proof %s, fixture %s", got, res.Proof)
	}
}

// proofAddress answers address-proof as a server holding token would, or with status/body when set. It
// fails the test if a token is ever sent to it.
func proofAddress(t *testing.T, token string, status int, body string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			t.Error("the token was sent to the new address before it proved itself")
		}
		if r.URL.Path != "/api/agent/address-proof" {
			w.WriteHeader(404)
			return
		}
		if status != 0 {
			w.WriteHeader(status)
			_, _ = w.Write([]byte(body))
			return
		}
		var req payload.AddressProofRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		sum := sha256.Sum256([]byte(token))
		_ = json.NewEncoder(w).Encode(payload.AddressProofResponse{Proof: AddressProof(hex.EncodeToString(sum[:]), req.DeviceID, req.Nonce)})
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestChangeAddressOffline(t *testing.T) {
	cases := []struct {
		name    string
		target  func(t *testing.T) string
		oldDown bool
		want    error
	}{
		{"proved", func(t *testing.T) string { return proofAddress(t, "tok-1", 0, "").URL + "/" }, true, nil},
		{"old server still answers", func(t *testing.T) string { return proofAddress(t, "tok-1", 0, "").URL }, false, ErrServerReachable},
		{"wrong token hash", func(t *testing.T) string { return proofAddress(t, "someone-else", 0, "").URL }, true, ErrAddressBadProof},
		{"unknown pc", func(t *testing.T) string {
			return proofAddress(t, "", 404, `{"error":"not_found","message":"x"}`).URL
		}, true, ErrAddressUnknownPC},
		{"not pc_reader", func(t *testing.T) string { return proofAddress(t, "", 404, "<html>").URL }, true, ErrAddressNotPCReader},
		{"new address down", func(t *testing.T) string { s := proofAddress(t, "", 0, ""); s.Close(); return s.URL }, true, ErrAddressUnreachable},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f := newServer(t)
			s := testService(t)
			var logs []string
			s.Log = func(_, _, m string) { logs = append(logs, m) }
			if _, err := s.Register(context.Background(), RegisterInput{ServerURL: f.URL, Key: "k", PIN: "123456", User: user()}); err != nil {
				t.Fatal(err)
			}
			old := f.URL
			if c.oldDown {
				f.Close()
			}
			target := c.target(t)
			got, err := s.ChangeAddressOffline(context.Background(), target)
			cfg, _ := config.Load()
			if !errors.Is(err, c.want) {
				t.Fatalf("err = %v, want %v", err, c.want)
			}
			if c.want != nil {
				if cfg.ServerURL != old {
					t.Fatalf("address changed to %q on a refusal", cfg.ServerURL)
				}
				return
			}
			if norm, _ := NormalizeServerURL(target); got != norm || cfg.ServerURL != norm {
				t.Fatalf("got %q, saved %q, want %q", got, cfg.ServerURL, norm)
			}
			for _, l := range logs {
				if contains(l, target) || contains(l, "tok-1") {
					t.Fatalf("log carries the address or token: %q", l)
				}
			}
		})
	}
}

func TestChangeAddressOfflineSameAddress(t *testing.T) {
	f := newServer(t)
	s := testService(t)
	if _, err := s.Register(context.Background(), RegisterInput{ServerURL: f.URL, Key: "k", PIN: "123456", User: user()}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ChangeAddressOffline(context.Background(), f.URL+"/"); !errors.Is(err, ErrSameAddress) {
		t.Fatalf("err = %v", err)
	}
}

func contains(s, sub string) bool { return sub != "" && strings.Contains(s, sub) }
