// Package update installs a new desktop app release (M8, Windows only): it compares versions, downloads
// the setup from the server the PC already uses (POST /api/agent/update/download, with the IT PIN),
// checks its size and SHA-256 against what the server announced, and starts it with the Windows admin
// prompt. The setup closes the running app itself. Nothing here logs the PIN or the device token.
package update

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"github.com/sealis04/pc_reader/agent/internal/api"
	"github.com/sealis04/pc_reader/agent/internal/payload"
)

// MaxSize is the largest setup the server accepts (64 MB).
const MaxSize = 64 << 20

var (
	// ErrFileCheck means the downloaded file did not have the announced size or SHA-256; it was deleted.
	ErrFileCheck = errors.New("the downloaded file failed the size or SHA-256 check")
	// ErrCancelled means the user (or IT) declined the Windows admin prompt.
	ErrCancelled = errors.New("installation cancelled")
	// ErrNotSupported is returned on systems other than Windows.
	ErrNotSupported = errors.New("installing updates is only supported on Windows")
)

var semver = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`)

// Parse reads MAJOR.MINOR.PATCH, ignoring "+build" metadata ("0.2.0+abc1234" is 0.2.0). ok is false for
// anything else (a pre-release, "0.1.0-dev", an empty string).
func Parse(v string) (out [3]int, ok bool) {
	core, _, _ := strings.Cut(strings.TrimSpace(v), "+")
	m := semver.FindStringSubmatch(core)
	if m == nil {
		return out, false
	}
	for i := range out {
		n, err := strconv.Atoi(m[i+1])
		if err != nil {
			return out, false
		}
		out[i] = n
	}
	return out, true
}

// Newer reports whether available is a higher version than running. An unparseable running version
// (a development build) counts as older; an unparseable available version is never newer.
func Newer(available, running string) bool {
	a, ok := Parse(available)
	if !ok {
		return false
	}
	r, ok := Parse(running)
	if !ok {
		return true
	}
	for i := range a {
		if a[i] != r[i] {
			return a[i] > r[i]
		}
	}
	return false
}

var hexSHA = regexp.MustCompile(`^[0-9a-f]{64}$`)

// Valid checks an update_available event before the app offers it.
func Valid(u payload.UpdateAvailable) bool {
	_, ok := Parse(u.Version)
	return ok && !strings.Contains(u.Version, "+") && u.Size > 0 && u.Size <= MaxSize && hexSHA.MatchString(u.SHA256)
}

// Dir is where setups are downloaded: PCREADER_HOME\updates when set (tests), else
// %LocalAppData%\PCReader\updates, else the user cache folder.
func Dir() (string, error) {
	if d := os.Getenv("PCREADER_HOME"); d != "" {
		return filepath.Join(d, "updates"), nil
	}
	if d := os.Getenv("LOCALAPPDATA"); d != "" {
		return filepath.Join(d, "PCReader", "updates"), nil
	}
	base, err := os.UserCacheDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(base, "PCReader", "updates"), nil
}

// FileName is the local name of a release's setup.
func FileName(version string) string { return "PC_READER-setup-" + version + ".exe" }

// Downloader fetches a release. HTTP should have no short overall timeout (the file can be large);
// Progress, when set, is called as bytes arrive.
type Downloader struct {
	HTTP     *http.Client
	BaseURL  string
	Token    string
	Dir      string
	Progress func(done, total int64)
}

// Download asks the server for want.Version with the IT PIN, streams it into Dir, checks the size and the
// SHA-256 against want (the announced values) and the response headers, and returns the file's path.
// A file that fails the check is deleted (ErrFileCheck). Older setups in Dir are removed after a good
// download. Server refusals come back as *api.Error (403 wrong_pin, 429, 404, 409) or api.ErrUnauthorized.
func (d *Downloader) Download(ctx context.Context, want payload.UpdateAvailable, pin string) (string, error) {
	if !Valid(want) {
		return "", errors.New("the announced update is not valid")
	}
	body, err := json.Marshal(payload.UpdateDownload{Version: want.Version, PIN: pin})
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(d.BaseURL, "/")+"/api/agent/update/download", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+d.Token)
	hc := d.HTTP
	if hc == nil {
		hc = &http.Client{}
	}
	res, err := hc.Do(req)
	if err != nil {
		return "", fmt.Errorf("cannot reach %s: %w", d.BaseURL, err)
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusUnauthorized {
		return "", api.ErrUnauthorized
	}
	if res.StatusCode != http.StatusOK {
		data, _ := io.ReadAll(io.LimitReader(res.Body, 4096))
		apiErr := &api.Error{Status: res.StatusCode}
		_ = json.Unmarshal(data, apiErr)
		return "", apiErr
	}
	// The headers must describe the announced file; a mismatch means it is not the file we were told about.
	if got := strings.ToLower(res.Header.Get("X-Content-SHA256")); got != "" && got != want.SHA256 {
		return "", ErrFileCheck
	}
	if res.ContentLength >= 0 && res.ContentLength != want.Size {
		return "", ErrFileCheck
	}

	if err := os.MkdirAll(d.Dir, 0o755); err != nil {
		return "", err
	}
	final := filepath.Join(d.Dir, FileName(want.Version))
	part := final + ".part"
	f, err := os.Create(part)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	n, err := copyWithProgress(ctx, io.MultiWriter(f, h), io.LimitReader(res.Body, want.Size+1), want.Size, d.Progress)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.Remove(part)
		return "", err
	}
	if n != want.Size || hex.EncodeToString(h.Sum(nil)) != want.SHA256 {
		_ = os.Remove(part)
		return "", ErrFileCheck
	}
	_ = os.Remove(final)
	if err := os.Rename(part, final); err != nil {
		_ = os.Remove(part)
		return "", err
	}
	removeOthers(d.Dir, filepath.Base(final))
	return final, nil
}

func copyWithProgress(ctx context.Context, w io.Writer, r io.Reader, total int64, progress func(done, total int64)) (int64, error) {
	buf := make([]byte, 64<<10)
	var done int64
	for {
		if err := ctx.Err(); err != nil {
			return done, err
		}
		n, rerr := r.Read(buf)
		if n > 0 {
			if _, err := w.Write(buf[:n]); err != nil {
				return done, err
			}
			done += int64(n)
			if progress != nil {
				progress(done, total)
			}
		}
		if rerr == io.EOF {
			return done, nil
		}
		if rerr != nil {
			return done, rerr
		}
	}
}

// removeOthers deletes earlier setups (and leftover partial downloads) next to keep.
func removeOthers(dir, keep string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if e.IsDir() || e.Name() == keep {
			continue
		}
		if strings.HasPrefix(e.Name(), "PC_READER-setup-") {
			_ = os.Remove(filepath.Join(dir, e.Name()))
		}
	}
}
