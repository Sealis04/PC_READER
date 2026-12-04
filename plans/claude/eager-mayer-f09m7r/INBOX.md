# INBOX — agent coordination

**Repository:** `Sealis04/PC_READER` — if your working directory is another repository, switch to a checkout of this one (`git remote -v`).
**Feature branch:** `claude/eager-mayer-f09m7r` (= `main` b93038f + this plan)
**Active builders:** builder-1 only
**Reviewer:** not used. **Do not fire the reviewer routine** (its prompt is written for another repository). When done, push and stop; the planner checks the work and reports to the user.
**Milestone:** M8 — desktop app updates and installer download. Plan: [`plans/m8-desktop-updates/plan.md`](../../m8-desktop-updates/plan.md). Earlier: `plans/m{1..7}-*/`.

## Overrides for the routine prompt

- **Branch:** your session is assigned its own branch (e.g. `claude/<name>`) and may not push elsewhere. Create it from the feature branch (`git fetch origin claude/eager-mayer-f09m7r && git checkout -B <your-assigned-branch> origin/claude/eager-mayer-f09m7r`), commit and push only there, then open a PR into `claude/eager-mayer-f09m7r` if you can; if not, say the branch name in your summary.
- **Database:** this repo uses Drizzle, not Prisma. Never `db:push`. After editing `server/src/db/schema.ts` run `cd server && bun run db:generate`; apply with `bun run db:migrate`.
- `PROJECT_STATE.md` / `HANDOFF.md` are in this folder; keep them short.

## Repo conventions

See the repo `CLAUDE.md`. Go tests with `-count=1`; `bun run lint` and `bun run test` from the root run everything (server tests need Postgres, `DATABASE_URL` defaults to `postgres://postgres@127.0.0.1:5432/pcreader_test`). The desktop app is its own Go module in `agent/desktop/` (Wails v2); shared logic in `agent/internal/`.

---

## builder-1 — M8 round 2: local-only hardening (2026-12-04) — CURRENT TASK

Round 1 (sections 1–4) is merged into `claude/eager-mayer-f09m7r`; its summary is under `### From builder-1 (M8)` below. Base your assigned branch on `origin/claude/eager-mayer-f09m7r` (it contains round 1). The owner runs **local-only first** (no tunnel: PCs and `/download` at `http://<LAN-IP>:3000`). Round 1 missed this amendment; implement it now, one commit each:

1. **Global cap on wrong download PINs.** Without a proxy, `clientIp()` uses whatever `X-Forwarded-For` the caller sends (spoofable) or `unknown` (one shared bucket). A per-IP limit alone lets a LAN client brute-force the 6-digit PIN by rotating the header. Add a second limit for `POST /api/download`: at most 30 wrong PINs per 10 minutes across all callers; when reached, refuse every attempt (429, `reason` logged in `installer_download_log`) until the window passes. Show it on `/updates` ("Download page locked for N min after too many wrong PINs"). Keep the per-IP limit. Tests for both, including rotating `X-Forwarded-For`.
2. **Docs/scripts for local mode.** README "Installer download page" and "Updating the desktop app": cover the LAN address as well as the tunnel; on the LAN the download is plain http (the hash check catches corruption, not a tampering device on the network) and guest Wi-Fi should be on a separate network. `setup.sh` / `setup.bat` closing notes show `http://<LAN-IP>:<port>/download` when there is no tunnel (twins: change both).

Planner answers to your round-1 questions: keep 404/409 before the PIN check; keep the X-Forwarded-For fallback (the global cap covers it); token surviving "New PIN now" is fine; counting CLI/pre-0.3 PCs as out of date is fine; add a short M8 note to `docs/technical-spec.md`.

**Done when:** `bun run lint` and `bun run test` pass. Push your branch, write `### From builder-1 (M8 round 2)` under the round-1 summary and stop. Do not fire the reviewer.

## builder-1 — M8 round 1: desktop app updates + installer download (2026-12-04) — DONE

Implement sections 1–4 of [`plans/m8-desktop-updates/plan.md`](../../m8-desktop-updates/plan.md) as separate commits, pushing after each. Section 1 changes `contracts/`: list the new schemas/events in your summary.

What the owner wants, in short: IT uploads the Windows setup on a new dashboard page **App updates**; Windows desktop apps that are behind get `update_available` over their stream and show **Install**; Install needs the IT PIN, downloads from the server the PC already uses, checks size and SHA-256, and runs the setup with the admin prompt (IT approves). Separately, a public `/download` page serves the current setup to anyone with the **download PIN**, which is separate from the IT PIN, shown on the dashboard and refreshed every 1 h / 8 h / 24 h. Windows only; Mac ignores updates for now. The server is reached through a Cloudflare Tunnel (see `docker-compose.yml` `tunnel` profile; IA_Transactions' `src/server/online/client-ip.ts` is the reference for `CLIENT_IP_HEADER`).

Keep in mind:
- Existing PCs report `agent_version` like `0.2.0+abc1234`; treat the `+…` part as build metadata.
- Releases and the download log are append-only. Never log a PIN, token or file URL with a token.
- `setup.bat` and `setup.sh` are twins: change both. `setup.bat` cannot be run on Linux; say so.
- The UAC launch and the desktop UI cannot be run on Linux: keep the Windows-only code thin and unit-test everything around it.

**Done when:** `bun run lint` and `bun run test` pass locally (CI does not run on PRs) and the desktop module vets (`cd agent/desktop && GOOS=windows CGO_ENABLED=0 go vet ./`). Say what you could not verify. Write a summary under `### From builder-1 (M8)` below and stop. Do not fire the reviewer.

### From builder-1 (M8)

**Status:** DONE (2026-12-04). Branch: `claude/beautiful-mendel-wwghn0` (from `claude/eager-mayer-f09m7r`), four commits, one per section. **Not pushed:** every `git push` from this session was refused by the session's permission check, so the commits exist only in this session's container. Someone needs to allow the push (or push the branch) and open the PR into `claude/eager-mayer-f09m7r`.

**Verified:** `bun run lint` (tsc + ESLint for every workspace, `go vet` + gofmt), `bun run test` (contracts 54, server 203, agent all packages), `GOOS=windows`/`darwin` `go vet ./...`, `cd agent/desktop && GOOS=windows CGO_ENABLED=0 go vet ./`, `next build` compiles every route (it then stops on Next's own version-advisory check, unrelated to M8). On a dev server: uploaded a fake `MZ` setup through `POST /api/dashboard/releases`, got the file through `/api/download` + `/api/download/file` with matching `Content-Length` / `X-Content-SHA256`, and checked `/updates` and `/download` (wrong PIN message, no dashboard nav) in Chromium.

**Not verified (cannot run on Linux):** the Wails window (banner, Install, progress), `ShellExecuteW runas` and the UAC prompt, the NSIS setup replacing a running 0.2.x/0.3.0 app, the CI desktop job (`node -p` reads `productVersion` and stamps `-X main.version=… -X main.commit=…`), `setup.bat` (not runnable here; `setup.sh` passes `bash -n` only, not a real run). Start the **agent** workflow by hand on the branch to build the setup.

**1. Versions, contracts, schema** — `wails.json` 0.3.0; CI stamps `main.version` = productVersion, `main.commit` = short sha; window shows `0.3.0 (abc1234)`. Desktop stream query adds `client=desktop&os=<GOOS>` (`events.Client.Desktop/OS`, `background.Runner.Desktop`); server stores `devices.agent_client` / `agent_os` (null for the CLI).
Contract changes: `events.request` gains optional `client` (`desktop`) and `os` (`windows`|`darwin`); `events.message` gains `update_available { version, size, sha256 }` (strict semver, 1..64 MB, lowercase hex); new `agent-api/update-download.request.schema.json` `{ version, pin }` (`validateUpdateDownloadRequest`). Fixtures: `events/query-desktop.json`, `events/update-available.json`, `update-download/request.json`. Go: `payload.UpdateAvailable`, `payload.UpdateDownload`, contract names `events-request`, `update-download`.
Migration `0009_eminent_mister_sinister.sql`: `app_releases`, `app_release_files`, `download_pin_state`, `installer_download_log`, enums `release_platform`, `download_log_reason`, `unlock_method` + `upload_release`, `install_update`.

**2. Server** — `lib/releases.ts` (semver, `isBehind`, upload validation, `versionSummary`), `lib/step-pin.ts` (HMAC truncation + local-time steps, now used by `it-pin.ts` too; IT PINs are unchanged byte for byte), `lib/download-pin.ts`, `lib/download.ts`, `lib/dashboard-updates.ts`, `lib/agent/update.ts`; routes `api/agent/update/download`, `api/dashboard/releases` (raw body, version in `X-Release-Version`, PIN in `X-IT-PIN`), `api/dashboard/download-pin` (GET / POST rotate / PUT step), `api/download`, `api/download/file`; pages `/updates`, `/download`; nav component hides the dashboard links on `/download`; devices list filter `?update=behind` ("App out of date (N)"); `clientIp()` honours `CLIENT_IP_HEADER`. Tests: `server/test/updates.test.ts` (22).

**3. Agent** — `internal/update` (Newer/Valid/Dir, `Downloader` with size + SHA-256 + header checks, deletes bad files and older setups, `run_windows.go` ShellExecuteW runas → `ErrCancelled`, `run_other.go` stub), `app.Service.DownloadUpdate`, `events.Client.OnUpdateAvailable`, `Runner.OnUpdateAvailable`, `bound/update.go` (`SetUpdateAvailable` ignores macOS / not newer, `Update`, `InstallUpdate`), shell + `main.js` banner. Tests in `internal/update`, `internal/events`, `internal/bound/update_test.go`.

**4. Scripts and docs** — `setup.sh` / `setup.bat`: tunnel on → `CLIENT_IP_HEADER=cf-connecting-ip` (also added to an existing tunnel env file without it); closing notes add bypass `/download`, `/api/download*`, `/_next/static/*`. `docker-compose.yml` passes `CLIENT_IP_HEADER`; `.env.example`; README sections "Updating the desktop app" and "Installer download page"; agent README; CLAUDE.md.

**For the planner to check / decide:**
- Agent download order: 404 (no release) and 409 (not current) are answered *before* the PIN check, so a stale Install does not use up a PIN try. Swap if you prefer PIN first.
- When `CLIENT_IP_HEADER` is set but a request lacks that header (a PC on the LAN address), `clientIp()` falls back to the old X-Forwarded-For logic instead of "unknown" (IA_Transactions returns "unknown").
- A download token stays valid after "New PIN now" (it is signed with the secret, not the generation) until its 10 minutes end; it stops working when a newer release is uploaded (`release_changed`, the browser is sent back to `/download?error=…`).
- "Out of date" counts registered Windows PCs of any client (CLI and pre-0.3 desktop included, since they need the manual install); `update_available` itself goes only to desktop+windows streams.
- `docs/technical-spec.md` was not updated for M8.

### From builder-1 (M8 round 2)

**Status:** DONE (2026-12-04). Branch: `claude/beautiful-mendel-a24250` (from `origin/claude/eager-mayer-f09m7r`), two commits, one per task.

**Verified:** `bun run lint` (all workspaces + `go vet`/gofmt) and `bun run test` (contracts 54, server 205, all agent packages) pass. `setup.sh` passes `bash -n`, and `lan_addresses /download` was run alone and prints `http://<ip>:<port>/download`. **Not verified:** `setup.bat` (it cannot run on Linux; CRLF line endings kept), and the `/updates` lock notice was not looked at in a browser (it is server-rendered and typechecks).

**1. Global cap on wrong download PINs** (`e6f310d`). `download-pin.ts`: `MAX_WRONG_DOWNLOAD_PINS_GLOBAL = 30`, `DOWNLOAD_LOCK_WINDOW_MS = 10 min`, `downloadLockedUntil(db, now)`. Once the last 10 minutes hold 30 or more `wrong_pin` rows from any IP, `redeemDownloadPin` refuses every attempt, the right PIN included. The check runs before the per-IP limit and the PIN check. The refusal is logged as the new reason `download_locked` and `POST /api/download` answers `429 { error: "download_locked", message: "The download page is locked for N min after too many wrong PINs", locked_until }`. `/download` shows that message as it is. `/updates` shows "Download page locked for N min after too many wrong PINs (until …)" in the Download PIN panel. The per-IP limit is unchanged. Migration `0010_absent_elektra.sql` (generated) adds the enum value `download_locked` and the index `installer_download_log_reason_idx (reason, created_at)` for the global count. New tests in `server/test/updates.test.ts`: 30 wrong PINs from rotating `X-Forwarded-For` addresses (4 per address, under the per-IP limit) lock the page for fresh IPs, the right PIN and `unknown`; the lock lifts exactly 10 min after the 30th newest wrong PIN; tries refused during the lock do not extend it; 29 wrong PINs do not lock. The existing per-IP test still passes.

**2. Local-mode docs/scripts** (`9620cc7`). README "Updating the desktop app" → Transport and "Installer download page" now cover `http://<LAN-IP>:3000/download` as well as the tunnel, say that on the LAN the download is plain http (the hash check catches corruption, not a tampering device on the network) and that guest Wi-Fi should be on a separate network, and document the global lock. `setup.sh` / `setup.bat` closing notes: with no tunnel and LAN binding, they print the installer page as `http://<LAN-IP>:<port>/download` per address plus the plain-http / guest Wi-Fi note. With the tunnel they print `<PUBLIC_URL>/download`. `docs/technical-spec.md` has a short M8 note under Deployment → Updates. The CLAUDE.md Download PIN line mentions the global lock.

**For the planner:** the lock is shared by everyone, so an attacker on the LAN can keep `/download` locked on purpose (30 wrong PINs every 10 minutes). The amendment accepts that trade-off: it is a denial of service, not a leak, and IT can still install from the `pcreader-desktop` CI artifact. The lock does not apply to the PC's `POST /api/agent/update/download`, which uses the IT PIN and its own per-device limit.

## reviewer

(not used for M8)
