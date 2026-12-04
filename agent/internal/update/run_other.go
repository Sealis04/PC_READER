//go:build !windows

package update

// Run is Windows only (the Mac app ignores updates for now).
func Run(string) error { return ErrNotSupported }
