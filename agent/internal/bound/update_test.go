package bound

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/sealis04/pc_reader/agent/internal/payload"
	"github.com/sealis04/pc_reader/agent/internal/update"
)

// updateServer serves the update download (IT PIN checked like the server) and passes everything else to
// the usual fake. status overrides the reply (e.g. 409); corrupt flips a byte of the file.
type updateServer struct {
	*httptest.Server
	body    []byte
	status  atomic.Int32
	corrupt atomic.Bool
	calls   atomic.Int32
}

func newUpdateServer(t *testing.T, a *App, f *fake) (*updateServer, payload.UpdateAvailable) {
	t.Helper()
	u := &updateServer{body: append([]byte("MZ"), []byte(strings.Repeat("setup", 5000))...)}
	sum := sha256.Sum256(u.body)
	want := payload.UpdateAvailable{Version: "0.3.0", Size: int64(len(u.body)), SHA256: hex.EncodeToString(sum[:])}
	u.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/agent/update/download" {
			f.Config.Handler.ServeHTTP(w, r)
			return
		}
		u.calls.Add(1)
		var req payload.UpdateDownload
		_ = json.NewDecoder(r.Body).Decode(&req)
		w.Header().Set("Content-Type", "application/json")
		switch {
		case u.status.Load() != 0:
			w.WriteHeader(int(u.status.Load()))
			_, _ = w.Write([]byte(`{"error":"conflict","message":"not current"}`))
		case req.PIN != f.pin:
			w.WriteHeader(403)
			_, _ = w.Write([]byte(`{"error":"wrong_pin","message":"That PIN is not the current IT PIN"}`))
		default:
			body := append([]byte(nil), u.body...)
			if u.corrupt.Load() {
				body[10] ^= 0xff
			}
			w.Header().Set("Content-Type", "application/octet-stream")
			w.Header().Set("X-Content-SHA256", want.SHA256)
			_, _ = w.Write(body)
		}
	}))
	t.Cleanup(u.Close)
	if err := a.svc.SetServerURL(u.URL); err != nil {
		t.Fatal(err)
	}
	return u, want
}

func windowsApp(t *testing.T) (*App, *fake, *updateServer, payload.UpdateAvailable, *[]string) {
	t.Helper()
	a, f := setup(t)
	register(t, a, f)
	a.goos = "windows"
	a.updateDir = filepath.Join(t.TempDir(), "updates")
	var ran []string
	a.runSetup = func(path string) error { ran = append(ran, path); return nil }
	u, want := newUpdateServer(t, a, f)
	return a, f, u, want, &ran
}

func TestUpdateIsShownOnlyOnWindowsAndWhenNewer(t *testing.T) {
	a, _ := setup(t)
	a.svc.Version = "0.3.0"
	u := payload.UpdateAvailable{Version: "0.4.0", Size: 10, SHA256: strings.Repeat("a", 64)}
	a.goos = "darwin"
	if a.SetUpdateAvailable(u) || a.Update().Available {
		t.Fatal("the Mac app must ignore updates")
	}
	a.goos = "windows"
	if a.SetUpdateAvailable(payload.UpdateAvailable{Version: "0.3.0", Size: 10, SHA256: u.SHA256}) {
		t.Fatal("the same version was offered")
	}
	if a.SetUpdateAvailable(payload.UpdateAvailable{Version: "0.4.0", Size: 10, SHA256: "nope"}) {
		t.Fatal("a malformed update was offered")
	}
	if !a.SetUpdateAvailable(u) {
		t.Fatal("a newer version was not offered")
	}
	if v := a.Update(); !v.Available || v.Version != "0.4.0" || v.Busy {
		t.Fatalf("view = %+v", v)
	}
	a.goos = "darwin"
	if res := a.InstallUpdate(testPin); res.OK || res.Message != updateMacMessage {
		t.Fatalf("%+v", res)
	}
}

func TestInstallNeedsThePinThenDownloadsChecksAndRuns(t *testing.T) {
	a, _, u, want, ran := windowsApp(t)
	if res := a.InstallUpdate(""); res.OK || res.Message != updateNoneMessage {
		t.Fatalf("no update: %+v", res)
	}
	a.SetUpdateAvailable(want)
	if res := a.InstallUpdate(""); res.OK || !res.NeedsPin || u.calls.Load() != 0 {
		t.Fatalf("without PIN: %+v (calls %d)", res, u.calls.Load())
	}
	if res := a.InstallUpdate("000000"); res.OK || !res.NeedsPin || !strings.Contains(res.Message, "not correct") {
		t.Fatalf("wrong PIN: %+v", res)
	}
	if len(*ran) != 0 {
		t.Fatal("setup ran after a wrong PIN")
	}
	var progress int
	a.OnUpdateProgress = func() { progress++ }
	res := a.InstallUpdate(testPin)
	if !res.OK || res.Message != updateStartedMessage {
		t.Fatalf("install: %+v", res)
	}
	if len(*ran) != 1 || filepath.Base((*ran)[0]) != "PC_READER-setup-0.3.0.exe" || progress == 0 {
		t.Fatalf("ran %v, progress events %d", *ran, progress)
	}
	data, _ := os.ReadFile((*ran)[0])
	if string(data) != string(u.body) {
		t.Fatal("the file on disk is not the setup")
	}
	if v := a.Update(); v.Busy {
		t.Fatalf("still busy: %+v", v)
	}
}

func TestInstallUsesTheSessionPin(t *testing.T) {
	a, _, _, want, ran := windowsApp(t)
	a.SetUpdateAvailable(want)
	unlockApp(t, a)
	if res := a.InstallUpdate(""); !res.OK || len(*ran) != 1 {
		t.Fatalf("%+v", res)
	}
}

func TestInstallFailures(t *testing.T) {
	t.Run("file check", func(t *testing.T) {
		a, _, u, want, ran := windowsApp(t)
		a.SetUpdateAvailable(want)
		u.corrupt.Store(true)
		if res := a.InstallUpdate(testPin); res.OK || res.Message != updateCheckFailed || len(*ran) != 0 {
			t.Fatalf("%+v", res)
		}
		if entries, _ := os.ReadDir(a.updateDir); len(entries) != 0 {
			t.Fatalf("left %d files", len(entries))
		}
		if !a.Update().Available {
			t.Fatal("the update should still be offered for another try")
		}
	})
	t.Run("cancelled at the admin prompt", func(t *testing.T) {
		a, _, _, want, _ := windowsApp(t)
		a.SetUpdateAvailable(want)
		a.runSetup = func(string) error { return update.ErrCancelled }
		if res := a.InstallUpdate(testPin); res.OK || res.Message != updateCancelledMessage || !a.Update().Available {
			t.Fatalf("%+v", res)
		}
	})
	t.Run("setup does not start", func(t *testing.T) {
		a, _, _, want, _ := windowsApp(t)
		a.SetUpdateAvailable(want)
		a.runSetup = func(string) error { return errors.New("boom") }
		if res := a.InstallUpdate(testPin); res.OK || !strings.Contains(res.Message, "could not be started") {
			t.Fatalf("%+v", res)
		}
	})
	t.Run("replaced by a newer upload", func(t *testing.T) {
		a, _, u, want, _ := windowsApp(t)
		a.SetUpdateAvailable(want)
		u.status.Store(409)
		if res := a.InstallUpdate(testPin); res.OK || res.Message != updateReplacedMessage || a.Update().Available {
			t.Fatalf("%+v", res)
		}
	})
	t.Run("server unreachable", func(t *testing.T) {
		a, _, u, want, _ := windowsApp(t)
		a.SetUpdateAvailable(want)
		u.Close()
		if res := a.InstallUpdate(testPin); res.OK || res.Message != offlineActionMessage {
			t.Fatalf("%+v", res)
		}
	})
}
