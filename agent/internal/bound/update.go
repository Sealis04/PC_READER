package bound

import (
	"errors"
	"fmt"
	"runtime"
	"strings"
	"sync"

	"github.com/sealis04/pc_reader/agent/internal/api"
	"github.com/sealis04/pc_reader/agent/internal/payload"
	"github.com/sealis04/pc_reader/agent/internal/update"
)

// Desktop app updates (M8, Windows only). The server announces a newer release over the events stream; the
// window shows "Version X is available" with Install. Install needs the IT PIN (the server checks it),
// downloads the setup from the server this PC already uses, checks its size and SHA-256, and starts it
// with the Windows admin prompt, which IT approves. The setup closes the app itself.

type updateState struct {
	mu        sync.Mutex
	available *payload.UpdateAvailable
	busy      bool
	phase     string // "downloading" or "starting" while busy
	done      int64
	total     int64
	lastPct   int
}

func (a *App) os() string {
	if a.goos != "" {
		return a.goos
	}
	return runtime.GOOS
}

// SetUpdateAvailable records an announced release (called by the shell). It is ignored on macOS (the Mac
// app has no updater yet), when it is not newer than this app, or when it is malformed. It reports
// whether the window should show it.
func (a *App) SetUpdateAvailable(u payload.UpdateAvailable) bool {
	if a.os() != "windows" || !update.Valid(u) || !update.Newer(u.Version, a.svc.Version) {
		return false
	}
	a.upd.mu.Lock()
	defer a.upd.mu.Unlock()
	a.upd.available = &u
	return true
}

// UpdateView is the update banner on My computer.
type UpdateView struct {
	Available bool   `json:"available"`
	Version   string `json:"version"`
	Size      string `json:"size"`
	Busy      bool   `json:"busy"`
	// Phase is "downloading" or "starting" while Busy.
	Phase   string `json:"phase"`
	Percent int    `json:"percent"`
}

// Update is what the banner shows ("Version X is available" and the download progress).
func (a *App) Update() UpdateView {
	a.upd.mu.Lock()
	defer a.upd.mu.Unlock()
	u := a.upd.available
	if u == nil {
		return UpdateView{}
	}
	v := UpdateView{Available: true, Version: u.Version, Size: fmt.Sprintf("%.1f MB", float64(u.Size)/(1<<20)), Busy: a.upd.busy, Phase: a.upd.phase}
	if a.upd.total > 0 {
		v.Percent = int(a.upd.done * 100 / a.upd.total)
	}
	return v
}

func (a *App) setPhase(busy bool, phase string) {
	a.upd.mu.Lock()
	a.upd.busy, a.upd.phase, a.upd.done, a.upd.total, a.upd.lastPct = busy, phase, 0, 0, 0
	a.upd.mu.Unlock()
	a.progressChanged()
}

func (a *App) progressChanged() {
	if a.OnUpdateProgress != nil {
		a.OnUpdateProgress()
	}
}

// dropUpdate forgets an announced release the server no longer offers (unless a newer one replaced it).
func (a *App) dropUpdate(version string) {
	a.upd.mu.Lock()
	if a.upd.available != nil && a.upd.available.Version == version {
		a.upd.available = nil
	}
	a.upd.mu.Unlock()
}

const (
	updateMacMessage       = "Updates are installed by IT on this computer."
	updateNoneMessage      = "No update is available."
	updateCheckFailed      = "The downloaded file failed the check and was deleted. Try again."
	updateCancelledMessage = "Installation cancelled."
	updateStartedMessage   = "The setup is running. Follow its steps; PC_READER closes while it installs and can be opened again afterwards."
	updateGoneMessage      = "This update is no longer offered by the server."
	updateReplacedMessage  = "A newer version was uploaded meanwhile. It will be offered in a moment."
)

// InstallUpdate downloads the announced release with the IT PIN (typed here, or the session's), checks it
// and starts the setup with the admin prompt. pin "" uses the session's PIN.
func (a *App) InstallUpdate(pin string) Result {
	if a.os() != "windows" {
		return fail(updateMacMessage)
	}
	a.upd.mu.Lock()
	want := a.upd.available
	a.upd.mu.Unlock()
	if want == nil {
		return fail(updateNoneMessage)
	}
	pin, msg, ok := a.actionPin(pin)
	if !ok {
		return Result{Message: msg, NeedsPin: true, FieldErrors: map[string]string{"pin": msg}}
	}
	if !a.busy.TryLock() {
		return fail("Another action is still running. Please wait.")
	}
	defer a.busy.Unlock()

	a.setPhase(true, "downloading")
	defer a.setPhase(false, "")
	path, err := a.svc.DownloadUpdate(a.ctx, *want, pin, a.updateDir, func(done, total int64) {
		a.upd.mu.Lock()
		a.upd.done, a.upd.total = done, total
		pct := int(done * 100 / max(total, 1))
		changed := pct != a.upd.lastPct
		a.upd.lastPct = pct
		a.upd.mu.Unlock()
		if changed {
			a.progressChanged()
		}
	})
	if err != nil {
		return a.updateFailure(err, want.Version)
	}

	a.upd.mu.Lock()
	a.upd.phase = "starting"
	a.upd.mu.Unlock()
	a.progressChanged()
	run := a.runSetup
	if run == nil {
		run = update.Run
	}
	if err := run(path); err != nil {
		if errors.Is(err, update.ErrCancelled) {
			a.svc.LogEvent("info", "update", "The update setup was cancelled at the admin prompt")
			return fail(updateCancelledMessage)
		}
		a.svc.LogEvent("error", "update", "The update setup could not be started")
		return fail("The setup could not be started: " + err.Error())
	}
	a.svc.LogEvent("info", "update", "The setup for version "+want.Version+" was started")
	return Result{OK: true, Message: updateStartedMessage}
}

func (a *App) updateFailure(err error, version string) Result {
	if res, handled := a.pinRefused(err); handled {
		return res
	}
	var apiErr *api.Error
	switch {
	case errors.Is(err, update.ErrFileCheck):
		return fail(updateCheckFailed)
	case errors.As(err, &apiErr) && apiErr.Status == 409:
		a.dropUpdate(version)
		return fail(updateReplacedMessage)
	case errors.As(err, &apiErr) && apiErr.Status == 404:
		a.dropUpdate(version)
		return fail(updateGoneMessage)
	case strings.Contains(err.Error(), "cannot reach"):
		return fail(offlineActionMessage)
	}
	return a.failure(err)
}
