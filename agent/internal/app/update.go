package app

import (
	"context"
	"net/http"

	"github.com/sealis04/pc_reader/agent/internal/payload"
	"github.com/sealis04/pc_reader/agent/internal/update"
)

// DownloadUpdate fetches the announced desktop release from the registered server with the IT PIN and
// checks it (update.Downloader). It returns the setup's path. The PIN and token are never logged.
// dir "" uses update.Dir().
func (s *Service) DownloadUpdate(ctx context.Context, want payload.UpdateAvailable, pin, dir string, progress func(done, total int64)) (string, error) {
	client, token, err := s.APIClient()
	if err != nil {
		return "", err
	}
	if dir == "" {
		if dir, err = update.Dir(); err != nil {
			return "", err
		}
	}
	// The same transport as the API client, but no overall timeout: a large file on a slow link may take
	// longer than an API call is allowed to.
	hc := &http.Client{}
	if client.HTTP != nil {
		hc.Transport = client.HTTP.Transport
	}
	d := &update.Downloader{HTTP: hc, BaseURL: client.BaseURL, Token: token, Dir: dir, Progress: progress}
	path, err := d.Download(ctx, want, pin)
	if err != nil {
		s.logf("warning", "update", "Version %s could not be downloaded", want.Version)
		return "", err
	}
	s.logf("info", "update", "Version %s was downloaded and checked", want.Version)
	return path, nil
}
