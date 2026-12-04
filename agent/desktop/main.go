// Command pcreader-desktop is the PC_READER window: IT setup, signup, "My computer" and
// "Update my details". This directory is its own Go module (see go.mod) so that Wails'
// bindings generator, which compiles the package without any build tags, can build it; a
// build tag would hide main.go from it. The logic the window calls is in ../internal/bound.
//
// The app also runs in the background: it starts at login (hidden, tray only), holds the
// connection to the server and acts on dashboard requests (../internal/background). Closing the
// window only hides it (and ends the IT PIN session); there is no quit item, so it runs until the user logs out
// (log out, restart and shut down always quit it: quit_darwin.go on macOS).
package main

import (
	"context"
	"embed"
	"os"
	"path/filepath"
	"sync"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/mac"
	"github.com/wailsapp/wails/v2/pkg/options/windows"
	wruntime "github.com/wailsapp/wails/v2/pkg/runtime"

	"github.com/sealis04/pc_reader/agent/internal/app"
	"github.com/sealis04/pc_reader/agent/internal/autostart"
	"github.com/sealis04/pc_reader/agent/internal/background"
	"github.com/sealis04/pc_reader/agent/internal/bound"
	"github.com/sealis04/pc_reader/agent/internal/locallog"
	"github.com/sealis04/pc_reader/agent/internal/payload"
)

//go:embed all:frontend/dist
var assets embed.FS

// version and commit are set at build time with -ldflags "-X main.version=... -X main.commit=...".
// version is wails.json's productVersion (semver, what the server compares for updates); commit is the
// short git hash, shown next to it in the window only.
var (
	version = "0.1.0-dev"
	commit  = ""
)

// displayVersion is "0.3.0 (abc1234)", or just the version for a build without a commit.
func displayVersion() string {
	if commit == "" {
		return version
	}
	return version + " (" + commit + ")"
}

// removeAutostartFlag removes the start-at-login entry and exits (for testing: see agent/README.md).
const removeAutostartFlag = "--remove-autostart"

func hasArg(flag string) bool {
	for _, a := range os.Args[1:] {
		if a == flag {
			return true
		}
	}
	return false
}

// shell is the desktop app's background half: the tray, the connection and the window hooks.
type shell struct {
	svc  *app.Service
	app  *bound.App
	log  *locallog.Store
	tray *tray

	mu     sync.Mutex
	ctx    context.Context // Wails' context; nil until the window runtime started
	cancel context.CancelFunc
}

func (s *shell) wailsCtx() context.Context {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.ctx
}

func (s *shell) showWindow() {
	ctx := s.wailsCtx()
	if ctx == nil {
		return
	}
	// Show works for a window hidden by --background or by the close button; the brief
	// always-on-top toggle brings it in front of other windows (focus-stealing rules on Windows).
	wruntime.WindowUnminimise(ctx)
	wruntime.WindowShow(ctx)
	wruntime.WindowSetAlwaysOnTop(ctx, true)
	wruntime.WindowSetAlwaysOnTop(ctx, false)
}

// reportNow is the tray's "Report now": the same scan and upload as the window's button, so it needs
// the IT PIN too. Without an unlocked session the window opens and asks for the PIN first.
func (s *shell) reportNow() {
	if !s.app.Session().HasPin {
		s.showWindow()
		s.emit("report-needs-pin")
		return
	}
	go func() {
		s.app.ReportNow()
		s.emit("reported")
		s.emit("session")
	}()
}

// refreshBranding fetches the agency name and logo and tells the window to redraw its header. It runs
// on launch and whenever the connection opens (the address may have changed, or IT edited the settings).
func (s *shell) refreshBranding() {
	s.app.RefreshBranding()
	s.emit("branding")
}

func (s *shell) emit(event string) {
	if ctx := s.wailsCtx(); ctx != nil {
		wruntime.EventsEmit(ctx, event)
	}
}

// ready runs once IT setup or signup is done (and on launch of a set-up computer): turn on
// start-at-login and (re)start the background connection.
func (s *shell) ready() {
	if err := autostart.Ensure(); err != nil {
		_ = s.log.Add(locallog.Warning, locallog.System, "Start at login could not be turned on")
	}
	s.startRunner()
}

// startRunner replaces any running connection with a fresh one (new token, new server address).
func (s *shell) startRunner() {
	s.mu.Lock()
	if s.cancel != nil {
		s.cancel()
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.cancel = cancel
	s.mu.Unlock()

	r := &background.Runner{
		Svc:     s.svc,
		Log:     s.log,
		Version: version,
		Desktop: true,
		OnStatus: func(st background.Status) {
			s.tray.SetStatus(st.Label())
			s.app.SetConnection(string(st), st.Label())
			s.emit("connection")
			if st == background.StatusConnected {
				go s.refreshBranding()
			}
		},
		OnPrompt: func(req payload.PendingRequest) {
			s.app.RaisePrompt(req.ID, req.Approval)
			s.showWindow()
			s.emit("prompt-details")
		},
		OnRecoveryKey: func() { s.emit("recovery-key") },
		// The address changed (IT's server move); the connection to the new one follows.
		OnMoved: func() { s.emit("connection") },
		// A newer release (Windows only; bound ignores it on macOS): the window shows the Install banner.
		OnUpdateAvailable: func(u payload.UpdateAvailable) {
			if s.app.SetUpdateAvailable(u) {
				s.emit("update")
			}
		},
	}
	go func() { _ = r.Run(ctx) }()
}

// openLog opens the local log, falling back to a temporary file so logging never blocks startup.
func openLog() *locallog.Store {
	if store, err := background.OpenLog(); err == nil {
		return store
	}
	store, err := locallog.Open(filepath.Join(os.TempDir(), "pcreader-"+locallog.DefaultFile))
	if err != nil {
		panic(err)
	}
	return store
}

func main() {
	if hasArg(removeAutostartFlag) {
		if err := autostart.Disable(); err != nil {
			println("error:", err.Error())
			os.Exit(1)
		}
		return
	}

	svc := app.New(version)
	s := &shell{svc: svc, log: openLog()}
	defer s.log.Close()
	svc.Log = func(level, category, message string) { _ = s.log.Add(level, category, message) }
	s.app = bound.New(svc, displayVersion())
	s.app.OnReady = s.ready
	s.app.OnUpdateProgress = func() { s.emit("update") }
	s.tray = newTray(s.showWindow, s.reportNow)

	err := wails.Run(&options.App{
		Title:     "PC_READER",
		Width:     980,
		Height:    760,
		MinWidth:  720,
		MinHeight: 560,
		AssetServer: &assetserver.Options{
			Assets: assets,
		},
		// Closing the window hides it (OnBeforeClose below); the app keeps running (tray) until the user
		// logs out. Hiding also ends the IT PIN session, so the app is view-only the next time it opens.
		OnBeforeClose: func(ctx context.Context) bool {
			s.app.LockITSettings()
			s.emit("session")
			wruntime.WindowHide(ctx)
			return true // prevent the close: the window is only hidden
		},
		// The start-at-login entry passes --background: tray only until the user opens the app.
		StartHidden: hasArg(autostart.BackgroundFlag),
		// Launching PC_READER again shows the window of the running copy.
		SingleInstanceLock: &options.SingleInstanceLock{
			UniqueId:               "pc-reader.desktop",
			OnSecondInstanceLaunch: func(options.SecondInstanceData) { s.showWindow() },
		},
		OnStartup: func(ctx context.Context) {
			s.mu.Lock()
			s.ctx = ctx
			s.mu.Unlock()
			s.app.Startup(ctx)
			s.tray.Start()
			// macOS: let log out / restart / shut down quit the app (OnBeforeClose would veto it).
			allowSystemQuit()
			// The saved name and logo show at once; this refreshes them when the server answers.
			go s.refreshBranding()
			// A computer that is already set up (registered) connects at once.
			if st, err := svc.Status(); err == nil && st.Registered && st.TokenErr == nil {
				s.ready()
			}
		},
		OnShutdown: func(context.Context) {
			s.mu.Lock()
			if s.cancel != nil {
				s.cancel()
			}
			s.mu.Unlock()
			s.tray.Stop()
		},
		Bind:    []interface{}{s.app},
		Windows: &windows.Options{Theme: windows.SystemDefault},
		Mac:     &mac.Options{Appearance: mac.DefaultAppearance},
	})
	if err != nil {
		println("error:", err.Error())
	}
}
