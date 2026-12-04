//go:build windows

package update

import (
	"errors"
	"path/filepath"

	"golang.org/x/sys/windows"
)

// Run starts the setup with the "runas" verb, so Windows shows the admin prompt (IT approves it on a
// standard account). It returns once the setup has started; the setup closes the running app itself.
func Run(path string) error {
	verb, err := windows.UTF16PtrFromString("runas")
	if err != nil {
		return err
	}
	file, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	dir, err := windows.UTF16PtrFromString(filepath.Dir(path))
	if err != nil {
		return err
	}
	err = windows.ShellExecute(0, verb, file, nil, dir, windows.SW_SHOWNORMAL)
	if errors.Is(err, windows.ERROR_CANCELLED) {
		return ErrCancelled
	}
	return err
}
