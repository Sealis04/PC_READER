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

## builder-1 — M8 desktop app updates + installer download (2026-12-04)

Implement sections 1–4 of [`plans/m8-desktop-updates/plan.md`](../../m8-desktop-updates/plan.md) as separate commits, pushing after each. Section 1 changes `contracts/`: list the new schemas/events in your summary.

What the owner wants, in short: IT uploads the Windows setup on a new dashboard page **App updates**; Windows desktop apps that are behind get `update_available` over their stream and show **Install**; Install needs the IT PIN, downloads from the server the PC already uses, checks size and SHA-256, and runs the setup with the admin prompt (IT approves). Separately, a public `/download` page serves the current setup to anyone with the **download PIN**, which is separate from the IT PIN, shown on the dashboard and refreshed every 1 h / 8 h / 24 h. Windows only; Mac ignores updates for now. The server is reached through a Cloudflare Tunnel (see `docker-compose.yml` `tunnel` profile; IA_Transactions' `src/server/online/client-ip.ts` is the reference for `CLIENT_IP_HEADER`).

Keep in mind:
- Existing PCs report `agent_version` like `0.2.0+abc1234`; treat the `+…` part as build metadata.
- Releases and the download log are append-only. Never log a PIN, token or file URL with a token.
- `setup.bat` and `setup.sh` are twins: change both. `setup.bat` cannot be run on Linux; say so.
- The UAC launch and the desktop UI cannot be run on Linux: keep the Windows-only code thin and unit-test everything around it.

**Done when:** `bun run lint` and `bun run test` pass locally (CI does not run on PRs) and the desktop module vets (`cd agent/desktop && GOOS=windows CGO_ENABLED=0 go vet ./`). Say what you could not verify. Write a summary under `### From builder-1 (M8)` below and stop. Do not fire the reviewer.

### Amendment from the planner (2026-12-04, after you started)

The owner will run **local-only first** (no tunnel: PCs and the `/download` page at `http://<LAN-IP>:3000`). Two additions:

1. **Global cap on wrong download PINs.** Without a proxy, `clientIp()` falls back to whatever `X-Forwarded-For` the caller sends (spoofable) or `unknown` (everyone shares one bucket). A per-IP limit alone then either lets a LAN client brute-force the 6-digit PIN by rotating the header, or lets one person lock everyone out. Add a second, global limit for `/api/download`: at most 30 wrong PINs per 10 minutes across all callers; when hit, refuse every attempt until the window passes (429) and show it on `/updates` ("Download page locked for N min after too many wrong PINs" + log rows). Keep the per-IP limit too. Test both.
2. **Docs/scripts for local mode:** README "Installer download page" and "Updating the desktop app" cover both the LAN address and the tunnel; say that on the LAN the download is plain http (hash check catches corruption, not a tampering device on the network) and that guest Wi-Fi should be separate. Setup closing notes show `http://<LAN-IP>:<port>/download` when there is no tunnel.

## reviewer

(not used for M8)
