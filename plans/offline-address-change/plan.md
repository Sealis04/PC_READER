# Offline server address change

Decided with the owner on 2026-12-09. Visual plan: https://claude.ai/artifact/SXFabE7GMCmSGHEQZYZnPh
Built in the planning session at the owner's request (no builder hand-off).

## Problem

A PC whose server moved while it was off cannot reach the old address. Settings then asks for the
recovery key the PC last saved, which can be an old or unknown version (the dashboard only reveals it when
the PC has reported its version). The PC was stuck.

## Decisions

| Topic | Decision |
| --- | --- |
| Who | Anyone at the PC, no IT PIN, no key |
| When | Only while the current server cannot be reached (no reply, timeout, 5xx), re-checked at save time |
| Verification | Before any token is sent, the new address must answer `POST /api/agent/address-proof { device_id, nonce }` with `hex HMAC-SHA256(key = stored token hash (hex, UTF-8), "pcreader-address-proof:v1\n" + device_id + "\n" + nonce)`. The PC computes the same from SHA-256 of its token and compares in constant time |
| Record | PC's local log only (uploaded with the next Send logs), never the address or token. Nothing on the dashboard |
| Scope | Desktop app only (not the CLI) |
| Server limits | Public endpoint, no token; 30 per minute per client IP, in memory (one server instance); 404 for unknown or deregistered devices |
| Accepted risk | A relay in front of the real server on the network passes the check; that access already exposes tokens on plain-http LANs |

## Changes

- `contracts/agent-api/address-proof.{request,response}.schema.json`, types + validators in `contracts/index.ts`, fixtures `contracts/fixtures/address-proof/` (real proof for the sample token).
- Server: `src/lib/agent/address-proof.ts`, route `src/app/api/agent/address-proof/route.ts`, tests `test/address-proof.test.ts`.
- Agent: `api.Client.AddressProof`, `app.Service.ChangeAddressOffline` (`internal/app/offlineaddress.go`), `bound.App.ChangeServerOffline`, `UnlockPrompt/UnlockResult.Offline` (also set while the background connection is offline), frontend *Change server address* screen.
- Docs: README (server move section, endpoint table), agent/README (server unreachable), CLAUDE.md.
