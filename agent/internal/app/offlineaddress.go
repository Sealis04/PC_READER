package app

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"time"

	"github.com/sealis04/pc_reader/agent/internal/api"
	"github.com/sealis04/pc_reader/agent/internal/config"
	"github.com/sealis04/pc_reader/agent/internal/payload"
)

// Why an offline address change did not happen. The address stays as it was in every case.
var (
	ErrServerReachable    = errors.New("the current server answers; change the address in Settings with the IT PIN")
	ErrSameAddress        = errors.New("that is already this computer's server address")
	ErrAddressUnreachable = errors.New("the new address did not answer")
	ErrAddressUnknownPC   = errors.New("the new address does not know this computer")
	ErrAddressNotPCReader = errors.New("the new address does not look like a PC_READER server")
	ErrAddressBadProof    = errors.New("the new address could not prove it is this computer's server")
)

// OfflineCheckTimeout bounds each request of an offline address change.
var OfflineCheckTimeout = 10 * time.Second

// AddressProof is the proof a server holding tokenHash (the hex SHA-256 of the device token) gives for
// deviceID and nonce (see contracts address-proof.response).
func AddressProof(tokenHash, deviceID, nonce string) string {
	m := hmac.New(sha256.New, []byte(tokenHash))
	m.Write([]byte(payload.AddressProofLabel + "\n" + deviceID + "\n" + nonce))
	return hex.EncodeToString(m.Sum(nil))
}

// ChangeAddressOffline switches to newURL without the IT PIN, but only while the current server cannot
// be reached and only after newURL proves it registered this PC: it answers a random challenge with an
// HMAC keyed by the stored hash of this PC's token. The token itself is never sent to newURL before
// that. It is recorded in the local log (no address, no token).
func (s *Service) ChangeAddressOffline(ctx context.Context, newURL string) (string, error) {
	u, err := NormalizeServerURL(newURL)
	if err != nil {
		return "", err
	}
	cfg, err := config.Load()
	if err != nil {
		return "", err
	}
	if cfg.DeviceID == "" || cfg.ServerURL == "" {
		return "", ErrNotRegistered
	}
	if u == cfg.ServerURL {
		return "", ErrSameAddress
	}
	token, err := s.tokens().Get(cfg.DeviceUUID)
	if err != nil {
		return "", err
	}

	// The current server must not answer: no reply, a timeout or a 5xx.
	pingCtx, cancel := context.WithTimeout(ctx, OfflineCheckTimeout)
	err = s.client(cfg.ServerURL).Ping(pingCtx)
	cancel()
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	var apiErr *api.Error
	if err == nil || (errors.As(err, &apiErr) && apiErr.Status < 500) {
		return "", ErrServerReachable
	}

	var nb [32]byte
	if _, err := rand.Read(nb[:]); err != nil {
		return "", err
	}
	nonce := hex.EncodeToString(nb[:])
	proofCtx, cancel := context.WithTimeout(ctx, OfflineCheckTimeout)
	got, err := s.client(u).AddressProof(proofCtx, cfg.DeviceID, nonce)
	cancel()
	refuse := func(why error) (string, error) {
		s.logf("warning", "system", "Did not change the server address offline (%s)", why.Error())
		return "", why
	}
	switch {
	case ctx.Err() != nil:
		return "", ctx.Err()
	case errors.As(err, &apiErr) && apiErr.Status == 404 && apiErr.Code == "not_found":
		return refuse(ErrAddressUnknownPC)
	case errors.As(err, &apiErr) && apiErr.Status < 500:
		return refuse(ErrAddressNotPCReader)
	case err != nil:
		return refuse(ErrAddressUnreachable)
	}
	sum := sha256.Sum256([]byte(token))
	want := AddressProof(hex.EncodeToString(sum[:]), cfg.DeviceID, nonce)
	if !hmac.Equal([]byte(got), []byte(want)) {
		return refuse(ErrAddressBadProof)
	}

	if err := s.SetServerURL(u); err != nil {
		return "", err
	}
	_ = s.RecordContact()
	s.logf("info", "system", "Changed the server address while the old server was unreachable (the new address proved it knows this computer)")
	return u, nil
}
