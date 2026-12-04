# Milestone 8 — Desktop app updates and installer download

Decided with the owner on 2026-12-04. Visual plan: https://claude.ai/artifact/6CqvSwxNE8PCHWSUiziXxB
Builds on M5 (IT PIN, `verifyPin`), M7 (`broadcast` in the notifier, server move) and the Cloudflare Tunnel option in the setup scripts.

## Goal

1. IT uploads a new Windows installer on the dashboard. Every Windows desktop app that is behind is told over its open events stream, shows "Update available", and installs it when someone at the PC presses **Install** with the IT PIN (IT approves the admin prompt).
2. A new PC can get the installer from a public page, `/download`, which asks for a **download PIN** that the dashboard shows and refreshes periodically.

**Out of scope:** macOS updates (the Mac app ignores update events for now), silent/automatic installs, rolling back to an older version, installer code signing (https through the tunnel protects the download for now), updating the CLI.

## Decisions

| Topic | Decision |
| --- | --- |
| Who installs | The user at the PC with IT present: Install needs the IT PIN (server-checked, `verifyPin` method `install_update`). Some staff accounts are not admins, so IT approves the UAC prompt |
| Platforms | Windows only. Releases are Windows releases; `update_available` goes only to desktop apps on Windows |
| Transport | The app downloads from the server address it already has (`config.json`). Recommended in docs: the Cloudflare Tunnel https address (as in IA_Transactions and the existing `--profile tunnel`); PCs on the LAN IP can be moved there with the M7 server move |
| Where files live | PostgreSQL: `app_releases` (metadata) + `app_release_files` (bytes, separate so lists never load them). Max 64 MB. No new Docker volume |
| Versions | One source: `agent/desktop/wails.json` `productVersion` (semver `MAJOR.MINOR.PATCH`), bumped to `0.3.0` in this milestone. CI stamps exactly that as `main.version` (commit goes in a separate `main.commit`). Server compares semver after dropping any `+…` suffix, so old `0.2.0+abc1234` counts as `0.2.0`; unparseable = behind |
| First rollout | PCs on 0.2.x have no updater: 0.3.0 is installed by hand once (setup over the old one keeps the registration). From then on, in-app |
| Upload | Dashboard page **App updates** (`/updates`): version + file + IT PIN (`upload_release`). Version must be valid and higher than the current one; file must start with `MZ`; SHA-256 and size computed by the server. Newest = current. Releases are never deleted (append-only list) |
| Announce | SSE `update_available { version, size, sha256 }` on connect when the app is behind, and broadcast to open streams on upload |
| Integrity | App checks size + SHA-256 before running; deletes the file on mismatch |
| Download PIN | Separate from the IT PIN. Own state row and secret, same derivation as the IT PIN but its own step: **1 h (default), 8 h or 24 h**, chosen on `/updates`; "New PIN now" bumps the generation. Shown on `/updates` with time left |
| Public page | `/download`: PIN form → `POST /api/download` `{ pin }` → short-lived signed token (10 min, bound to the release) → `GET /api/download/file?token=…` serves `PC_READER-setup-<version>.exe`. PIN never in a URL. 5 wrong per minute per client IP; every attempt in append-only `installer_download_log` (never the PIN) |
| Client IP behind the tunnel | Like IA_Transactions `src/server/online/client-ip.ts`: `CLIENT_IP_HEADER` (setup sets `cf-connecting-ip` when the tunnel is on). Without it, today's behaviour. Applies to `clientIp()` everywhere |
| Cloudflare Access | Docs and setup closing notes add Bypass paths `/download`, `/api/download*` and `/_next/static/*` (the page needs its assets) next to `/api/agent/*` and `/api/branding*` |
| Builders | Builder 1 only, sections below in order, one commit each |

## Work breakdown (Builder 1)

### 1. Versions, contracts and schema (first commit; INBOX note)
- `wails.json` → `0.3.0`; CI (`.github/workflows/agent.yml`) reads `productVersion` and stamps `-X main.version=<it> -X main.commit=<sha7>` for the desktop build; show `version (commit)` where the app shows its version.
- Desktop app connects to `/api/agent/events` with `client=desktop&os=windows|darwin` in addition to `agent_version` (CLI sends nothing new). Store `devices.agent_client`, `devices.agent_os`.
- Contracts: `events.message` gains `update_available { version, size, sha256 }`; `update-download.request` `{ version, pin }`; fixtures; Go types and tests.
- Drizzle + `bun run db:generate`: `app_releases` (id, version unique, platform `windows`, size, sha256, filename, created_at, client_ip), `app_release_files` (release_id PK/FK, bytes bytea), `download_pin_state` (id 1, secret, generation, step_hours, rotated_at), `installer_download_log` (append-only: release_id null, success, reason, client_ip, created_at), `unlock_method` + `upload_release`, `install_update`.

### 2. Server
- `lib/releases.ts` (only code touching releases): semver parse/compare, upload validation, current release, `isBehind(device)`.
- `/updates` page: current release, upload form, release history, devices by version with "Out of date (N)" (also as a device-list filter), download PIN card (PIN, expires in, step 1/8/24 h, New PIN now).
- Events: `update_available` on connect (desktop + windows + behind) and broadcast on upload.
- `POST /api/agent/update/download` (device token; IT PIN `install_update`): 409 if not the current version, streams bytes with `Content-Length` and `X-Content-SHA256`.
- `lib/download-pin.ts`: derive/verify (shares the HMAC/truncation code with `it-pin.ts`, refactor into a helper), rate limit, log. `/download` page (branding, PIN form, "No installer yet" state), `POST /api/download`, `GET /api/download/file`.
- `CLIENT_IP_HEADER` in `clientIp()`.
- Tests: semver incl. `+sha` suffix, upload validation (not higher, bad header, too large, wrong PIN 403/429), announce on connect/upload and not to CLI/mac/up-to-date, agent download (PIN, 409, hash header), download PIN rotation by step and generation, token expiry/tamper, rate limit + log rows, client IP header.

### 3. Agent (Windows)
- `internal/update`: compare versions, download to `%LocalAppData%\PCReader\updates\` (stream, size + SHA-256 check, delete older files), start the setup with `ShellExecuteW` verb `runas` (`golang.org/x/sys/windows`); non-Windows stub returns "not supported". Never log the PIN or token.
- `events.Client.OnUpdateAvailable`; desktop: banner on My computer "Version X is available" + **Install** (uses the existing PIN session/prompt), progress, errors: wrong PIN, server unreachable, file check failed, "Installation cancelled" when UAC is declined. The setup closes the app itself (existing `taskkill`). Mac: ignore the event.
- Tests for `internal/update` (fake server, hash mismatch, size mismatch), `internal/events`, `internal/bound`.

### 4. Scripts and docs
- `setup.sh` / `setup.bat` (twins): when the tunnel is on, write `CLIENT_IP_HEADER=cf-connecting-ip`; closing notes list the new Access bypass paths. `.env.example`.
- README: "Updating the desktop app" (first manual 0.3.0 install, then upload → Install), "Installer download page"; agent README; CLAUDE.md layout + conventions lines.

## Accepted risks
- No dashboard login: anyone past Cloudflare Access can read the download PIN and upload a release (upload still needs the IT PIN).
- The download PIN only limits who fetches the installer; the installer alone cannot register a PC (that needs the recovery key and IT PIN).
- PCs that stay on the plain LAN address download over http; the hash check catches corruption, not a tampering network. Signing can come later.
