# PC_READER — Device Inventory & Tracking App

Internal tool for registering agency computers, collecting their hardware specs automatically on Windows and macOS, tagging units and components with inventory numbers, and tracking assignments, status history, network health and Preventive Maintenance reports from a web dashboard.

## Documentation

- [Technical specification](docs/technical-spec.md): goals, architecture, components, data model, scan field mapping, agent API, reporting behavior, security, non-functional requirements, deployment and open questions.
- [Milestone 1 plan](plans/m1-thin-slice/plan.md): the end-to-end thin slice being built now.

## Run the server

Requires only Docker Desktop (or Docker Engine with Compose). Run the guided setup from the repo root:

- Windows: double-click `setup.bat` (or run it in a terminal)
- Linux / macOS: `./setup.sh`

It asks **Development** or **Production**, then:

1. Writes the env file (`.env` for dev, `.env.prod` for prod; both git-ignored) with a random database password, enrollment key and `SECRETS_KEY`. An existing file can be kept, or replaced: the old one is saved as `<file>.bak-<time>` and its `ENROLLMENT_KEY`, `SECRETS_KEY` and `IT_PIN_SECRET` can be carried over (a new `SECRETS_KEY` makes saved secret fields and stored recovery keys unreadable). `ENROLLMENT_KEY` only seeds the first recovery key of a new database; after that the dashboard shows and rotates the key (see [Recovery key](#recovery-key-milestone-7)).
2. Asks for the port (a production re-run suggests the current one and asks before changing it, since that cuts off every PC) (suggests a free one and names whatever holds a taken one), the time zone and, optionally, a Cloudflare Tunnel.
3. Builds the image, starts Postgres, re-applies the database password to an existing volume (`scripts/reset-db-password.sh`), runs migrations, starts the server and waits until it answers.
4. Offers the Windows Firewall rule for the port (Linux: prints the `ufw` / `firewalld` command) and prints the LAN addresses PCs use, plus the rebuild, stop and backup commands.

Dev and prod are separate Compose projects (`pcreader-dev`, `pcreader`), so both can run on one machine without sharing data. Dev adds `compose.local.yml`, which also publishes Postgres on `127.0.0.1:DB_PORT` for `bun run dev` and the tests. If an earlier `docker compose up` left a database volume, setup offers to keep using it. Running it again is safe.

By hand instead: `cp .env.example .env`, set `ENROLLMENT_KEY` and `POSTGRES_PASSWORD`, then `docker compose up -d --build`.

Open http://localhost:3000. Other computers on the same network use `http://<this computer's IP>:3000` (allow the port through the firewall). It uses plain HTTP and has no dashboard login, so run it only on a trusted network.

**Cloudflare Tunnel (optional).** Setup can add one (`--profile tunnel`, public hostname → Service HTTP `app:3000`) so PCs outside the office reach the server over https. Because anyone who opens the dashboard can read the IT PIN, put a **Cloudflare Access** application on the hostname and add a Bypass policy only for the paths PCs use: `/api/agent/*` (device token, or enrollment key + PIN at signup) and `/api/branding*` (public). For the installer download page also bypass `/download`, `/api/download*` and `/_next/static/*` (the page's scripts and styles); the page and the file need the download PIN. With the tunnel on, setup writes `CLIENT_IP_HEADER=cf-connecting-ip` so per-IP limits and logs see the real caller (Cloudflare sets that header itself); without it the server uses the first `X-Forwarded-For` address as before.

## Develop

Requires [bun](https://bun.sh) 1.4 and PostgreSQL 16.

```sh
bun install
bun run lint
bun run test                       # uses DATABASE_URL, default postgres://postgres@127.0.0.1:5432/pcreader_test
cd server && DATABASE_URL=... ENROLLMENT_KEY=... bun run db:migrate && bun run dev
```

See [CLAUDE.md](CLAUDE.md) for layout and conventions.

## Agency name, logo and inventory prefix (Settings)

Every server is set up for one agency on the dashboard's **Settings** page (`/settings`, top-bar link):

- **Agency name** (1-100 characters): shown in the dashboard's top bar and browser tab title, and in the desktop app's window header. Default `PC_READER`.
- **Logo**: PNG, JPEG or WebP, at most 512 KB (no SVG). Stored in the database and served at `GET /api/branding/logo?v=<version>`; replacing it changes the version, so caches refresh. *Remove logo* goes back to the name only.
- **Inventory prefix** (2-10 characters, A-Z and 0-9, saved in capitals): default `INV`. Changing it affects **new** numbers only; numbers already issued stay as they are and the per-year counter carries on. A server that already issued `IA-YYYY-NNNNN` numbers before this feature gets the prefix `IA` from the migration, so nothing changes for it until someone edits it.

The desktop app reads the name and logo from the public `GET /api/branding` (`{ "name", "logo_url" }`, no token needed), on launch and whenever its connection opens, and keeps a copy in `config.json`, so the window shows them even when started offline after one successful fetch. The window title and the tray stay "PC_READER", and printed labels carry no agency name.

**Accepted risk:** the dashboard has no login yet, so anyone who can open `/settings` can change the name, logo and prefix (like the IT PIN page, it must stay on the agency network). Staff login is planned.

API: `GET /api/dashboard/settings`; `POST /api/dashboard/settings` with `{ "agency_name"?, "inventory_prefix"? }`; `POST /api/dashboard/settings/logo` (the image as the request body with its `Content-Type`); `DELETE /api/dashboard/settings/logo`. Errors: 400 bad input, 413 logo too big, 415 wrong type.

`DISPLAY_TIMEZONE` (default `Asia/Manila`) sets the time zone of the dashboard, the inventory year and the IT PIN hour; set it to your own zone in `.env`.

## Inventory numbers, statuses and labels (Milestone 4)

Devices (not components yet) get an inventory number, a status and a location from the device page.

- **Format:** generated numbers are `PREFIX-YYYY-NNNNN` (e.g. `INV-2026-00123`; the prefix is set on the Settings page, see below): the year in `DISPLAY_TIMEZONE`, then a 5-digit counter that restarts each year. Staff can instead type an existing sticker number (trimmed, at most 50 characters, unique ignoring case).
- **Counter:** `inventory_counters` holds the highest value issued per year and only goes up. "Assign next number" bumps it inside the transaction (row-locked), so two staff cannot get the same number; a typed number that matches the pattern raises the counter to at least its value. Clearing or changing a number never lowers the counter, so a number is not issued twice. Year 2026 stops at `PREFIX-2026-99999`. A typed number counts as generated only when it uses the *current* prefix.
- **Statuses:** In use, Spare, Under repair, For disposal, Disposed, Lost. Changes are one device at a time with an optional reason.
- **History:** `status_history` (status) and `device_field_history` (number, location) are append-only; the device page merges them with assignment changes into one timeline. `changed_by` is null until the dashboard has staff login.
- **API:** `POST /api/dashboard/devices/{id}/inventory` with `{ "action": "assign_next" | "set_number" | "clear_number" | "set_status" | "set_location", "value"?, "status"?, "reason"? }`. Errors: 400 bad input, 404 unknown device, 409 number taken or device already numbered.
- **Label:** `/devices/{id}/label` is a print-friendly page (number, QR code of the number, hostname, serial number) that uses the browser's print dialog. The QR code is generated on the server; no external service is used.
- **Location from the PC:** the desktop app asks for it (free text, required) at sign-up and in *Update my details* / *Confirm my details*. It goes through `setLocation`, so the device history shows it with the reason "Set on the PC at sign-up" or "Changed on the PC". The form is prefilled with the server's current value (`GET /api/agent/me` returns `location`), and the app sends `location` only when it was changed there, so an edit IT made on the dashboard is not overwritten. Older apps and the CLI send none and leave it as it is.
- **List:** `/devices` shows number, status and location, can be filtered by status, department, OS and connection, and searched by number, hostname, serial number, user name or employee ID.

## Custom fields and secret fields (Milestone 6)

IT defines extra fields once for every computer on the dashboard's **Fields** page (top bar) and fills them in per device on its page, under *Custom fields*.

- **Types:** *Text* (up to 500 characters), *Date* (`YYYY-MM-DD`) and *Secret* (up to 1000 characters, e.g. a local admin password). Fields can be added, renamed, reordered and archived; archiving hides a field but keeps its values, and fields are never deleted. The type cannot change.
- **History and search:** text and date changes are appended to the device history with the old and new value. The device list search also matches text fields, and a date field can be filtered *on or after / on or before*. Secrets are never searchable and never shown in the list.
- **Secrets are encrypted:** each value is stored as AES-256-GCM ciphertext with its own random nonce, bound to its device and field. The key is `SECRETS_KEY` in `.env` (32 random bytes, base64: `openssl rand -base64 32`). Without it the server still starts, but secret fields are disabled and the Fields page says so. **Back the key up together with the database; a lost key means lost secrets**, and changing it makes existing secrets unreadable (no re-encryption step yet).
- **Revealing or changing a secret needs the current IT PIN** (same check and rate limit as everywhere: 403 `wrong_pin`, 429 `too_many_attempts`). *Reveal* shows the value for 30 seconds with a Copy button, then hides it. The device page lists every reveal, change and clear (also refused ones) with time and client IP in *Secret access*; the history shows secret changes only as "changed". The value is never written to a log or history row, and no response other than `POST /api/dashboard/devices/{id}/fields/{field}/reveal` carries it.
- **Never sent to PCs:** custom fields and secrets are dashboard/server only; the agent and the desktop app do not see them.
- **API (no login, like the rest of the dashboard):** `GET/POST /api/dashboard/fields`, `PATCH /api/dashboard/fields/{id}`, `POST /api/dashboard/fields/order`, `GET /api/dashboard/devices/{id}/fields`, `PUT .../fields/{field}` (text/date), `PUT .../fields/{field}/secret` and `POST .../fields/{field}/reveal` (both with `pin`).
- **Accepted risk:** there is no dashboard login yet, so anyone who can open the dashboard can also read the IT PIN and reveal secrets. Every reveal is logged. This is fixed when staff login arrives.

## Recovery key (Milestone 7)

The enrollment key is now the **recovery key**: the key IT types when setting up a PC, and the key that opens a PC's Settings when its server cannot be reached.

- **Where it lives:** in the database (`recovery_keys`), encrypted with `SECRETS_KEY` (AES-256-GCM, context `recovery-key:<version>`); read and written only by `server/src/lib/recovery-key.ts`. On an empty table `ENROLLMENT_KEY` from the env file becomes **version 1** unchanged (an existing install keeps its key, PCs and setups keep working); without `ENROLLMENT_KEY` the server makes one. Once keys exist, the env value is ignored, and Settings says so when it differs.
- **Format of new keys:** 16 characters from `ABCDEFGHJKMNPQRSTUVWXYZ23456789` (no 0/O, 1/I/L) in four groups, e.g. `K7QM-2XRP-9WDF-H4TN`. Typed case-insensitively, dashes and spaces optional.
- **Rotation:** a new key every 30 days (the server checks on start and hourly; a server timer, not PC polling) and on demand: dashboard **Settings → Recovery key → New key now** with the current IT PIN. Only the **current** version registers a PC. Older versions are kept (encrypted): they still open Settings on the PCs that hold them, offline, but never register a PC.
- **Seeing the key:** Settings → **Show key** (current IT PIN) shows it for 30 seconds with Copy. A device page shows *Recovery key: v7 (current)* / *v5 (2 behind)* / *unknown* and **Show this PC's recovery key** (the version that PC holds). Every reveal and rotation, successful or not, is appended to `recovery_key_access_log` (never the key).
- **Keeping PCs in step:** the server never sends the key. Over the events stream it sends `recovery_key` with the version and a salted PBKDF2-SHA256 hash of the normalized key (on connect when the PC has not acknowledged the current version, and to every open stream on rotation). The PC replaces its stored hash and acknowledges with `POST /api/agent/recovery-key/ack { version }`. The device list has a **Recovery key behind (N)** filter.
- **A PC that missed updates:** IT sees the version it holds on the device page and can reveal that version. The person at the PC sees *"This computer missed a security update. Connect to the office network."* after 30 days without reaching the server; it goes away on the next connection. `pcreader status` shows the version and the last contact.
- **Without `SECRETS_KEY`:** nothing is stored; `ENROLLMENT_KEY` stays the key as before (no rotation, no reveal, no push) and Settings says why. The server still starts.
- **Accepted risk:** without a dashboard login, anyone who can open the dashboard can read the IT PIN and so reveal the key. Every reveal is logged.

## Moving the server (Milestone 7)

Give the server a stable address from the start: a name such as `pcreader.office.local` (DNS or the router) or a DHCP reservation. When it has to move anyway (new IP, port or hostname):

1. Start the server at the new address **on the same database** (or let it answer on both addresses for a while).
2. Dashboard **Settings → Server address**: enter the new URL and the current IT PIN. The server tells every connected PC at once and every other PC when it next connects, as long as the move is active.
3. Each PC calls `GET <new url>/api/agent/me` with its own token. Only if the new address answers with the **same device id** does it report `moved` to the old server (`POST /api/agent/move-result`), save the address and reconnect there. Otherwise it keeps the old address and reports why: `unreachable`, `unknown_device`, `different_device` or `invalid_url`.
4. Settings shows how many PCs moved, are waiting (not connected since the move started) and which did not move and why; the device page shows the same per PC. **Cancel move** stops telling PCs (those that moved stay moved). Results are append-only (`server_move_results`).

A PC that misses the move entirely (off for the whole time, then the old address is gone) can be pointed at the new address **without the IT PIN or key**: while its server cannot be reached, the Settings prompt offers *Change server address*. The app first checks that the old address really does not answer, then sends the new address only its device id and a random nonce (`POST /api/agent/address-proof`, no token) and switches only if the reply is the HMAC of that nonce keyed with the stored hash of this PC's token, which only the server that registered it holds. A wrong, unknown or wiped server is refused and the address stays. The change is written to the PC's local log (uploaded with the next *Send logs*), not to the dashboard. Residual risk: someone who can put a relay in front of the real server on the network still passes; that access already exposes tokens on a plain-http LAN. IT can still open Settings offline with the recovery key the PC holds (shown on its device page). `setup.bat` / `setup.sh` ask for confirmation before a production re-run changes `APP_PORT`, because that cuts off every PC.

## Updating the desktop app (Milestone 8)

Windows only for now; the Mac app ignores updates, and the CLI is not updated this way.

- **One version source:** `agent/desktop/wails.json` `productVersion` (semver `MAJOR.MINOR.PATCH`, `0.3.0` since M8). CI stamps exactly that as the app's version and the short commit separately; the window shows `0.3.0 (abc1234)`. Bump `productVersion` for every release you upload.
- **First rollout:** PCs on 0.2.x have no updater. Install 0.3.0 by hand once (run the setup over the old one; the registration is kept). From then on updates come through the app.
- **Upload:** dashboard **App updates** (`/updates`): version, the `PC_READER-setup.exe` from the `pcreader-desktop` artifact, and the current IT PIN. The version must be higher than the current one, the file must be a Windows program (`MZ`) of at most 64 MB; the server computes size and SHA-256. The highest version is current. Releases are stored in PostgreSQL (`app_releases` + `app_release_files`) and never deleted.
- **What PCs see:** every open Windows desktop app that is behind gets `update_available { version, size, sha256 }` at once, and the others when they connect (the desktop app's stream says `client=desktop&os=windows`; versions like `0.2.0+abc1234` count as `0.2.0`, unknown ones as behind). *My computer* shows **Version X is available** with **Install**.
- **Install:** needs the IT PIN (method `install_update`). The app downloads the setup from the server address it already uses (`POST /api/agent/update/download`) into `%LocalAppData%\PCReader\updates`, checks size and SHA-256 (a file that fails is deleted), and starts it with the Windows admin prompt; IT approves it on standard accounts. The setup closes the app and offers to start it again. Declining the prompt shows *Installation cancelled*.
- **Overview:** `/updates` lists PCs by version with **Out of date (N)**; the device list has the same filter (*App out of date*).
- **Transport:** the app downloads from whatever address the PC already uses. **Local-only** (no tunnel): that is `http://<LAN-IP>:3000` (or your `APP_PORT`), plain http. The size and SHA-256 check catches a damaged download, not a device on the network that swaps the file and the hash in transit (the setup is not signed yet), so keep PCs on a trusted office network and guest Wi-Fi on a separate network. **With the Cloudflare Tunnel** the download is https; PCs still on the LAN address can be moved there with *Settings → Server address* (M7).

## Installer download page (Milestone 8)

A new PC gets the installer from **`/download`** (public, no dashboard): `http://<LAN-IP>:3000/download` (or your `APP_PORT`) when the server is local-only, `https://<tunnel hostname>/download` with the Cloudflare Tunnel; `setup.sh` / `setup.bat` print the right address at the end. It asks for the **download PIN**, which is not the IT PIN. `/updates` shows it with the time left, lets IT pick how often it changes (**1 h** default, **8 h**, **24 h**, in `DISPLAY_TIMEZONE`) and **New PIN now**. A correct PIN returns a link valid for 10 minutes and bound to the current release (`POST /api/download` → `GET /api/download/file?token=…`; the PIN is never in a URL). Five wrong PINs per minute per client IP are refused. Without a proxy in front the client IP comes from the caller's own `X-Forwarded-For` (or is `unknown`), which anyone on the LAN can change, so there is also a global limit: after **30 wrong PINs in 10 minutes from all callers together** every attempt, the right PIN included, is refused (`429 download_locked`) until the window passes, and `/updates` shows "Download page locked for N min after too many wrong PINs". Every try and download is appended to `installer_download_log` (never the PIN or link; refused tries during a lock as `download_locked`). On the LAN the page and the file are plain http: the setup's SHA-256 shown on the page catches a damaged file, not a device on the network that tampers with it, so keep guest Wi-Fi on a separate network; behind the tunnel they are https. The installer alone cannot register a PC: that still needs the recovery key and the IT PIN. With Cloudflare Access, add the bypass paths listed under *Run the server*.

## The hourly IT PIN: the desktop app is view-only without it (Milestone 5)

**What users can do without the IT PIN: view only.** The person at the PC can open *My computer* and *Full details*. Everything else needs IT's approval, usually the current PIN typed by IT: **Report now** (window button and tray item), **signup** (and `pcreader register --pin`), **Update my details** and **Settings**. Work the dashboard asks for (*Scan now*, *Send logs*) needs no PIN.

**"Ask user to confirm details" carries IT's approval.** When staff press it on the dashboard, the server sends the request to that PC with a one-time approval code (HMAC of the request id with the IT PIN secret; nothing extra is stored). The window opens on *Confirm my details*, and the user can save their name, email, department, position and phone **once, without the PIN**. The employee ID is read-only there (moving the PC to someone else still needs the PIN). The server accepts the code only for that PC's open request, within 24 hours, with the same employee ID; the save closes the request, so the code is used up. A request the user leaves for 24 hours is closed as failed ("The user did not confirm within 24 hours") and a new one can be sent. These saves appear on the device page as *Confirm details (IT request)*. *Update my details* opened by the user still needs the PIN. A correct PIN keeps the app unlocked for 10 minutes (one PIN covers several actions) or until the window is hidden; a small "Unlocked for IT · Lock" indicator shows it. The server enforces this, not only the app:

| Endpoint | PIN |
| --- | --- |
| `POST /api/agent/register` | `it_pin` required, checked after the enrollment key; no device yet, so wrong PINs are limited per client IP (`X-Forwarded-For`) |
| `PUT /api/agent/user` | `it_pin`, or `confirm` (request id + approval code of an open "confirm details" request, same employee ID): `403 approval_invalid` when used, expired or wrong, `403 pin_required` for a different employee ID |
| `POST /api/agent/scans` | `it_pin` required when `scan_type` is `manual`; `scheduled`, `startup` and `on_demand` need none |
| `POST /api/agent/settings-unlock` | `pin` (Settings) |
| `POST /api/agent/update/download` | `pin` required (Install an app update, M8) |
| `POST /api/agent/address-proof` | none, and no token: public, 30 per minute per client IP (offline address change) |

A wrong or old PIN is `403 wrong_pin`; 5 wrong PINs per device (per IP at signup) within a minute are `429 too_many_attempts`, across all of these (wrong approval codes count too). Every checked attempt is appended to `settings_unlock_attempts` with its method (Signup, Update my details, Confirm details (IT request), Report now, Settings) and the device page lists the recent ones. There is no offline fallback for these actions (only Settings can use the enrollment key): offline, the app says "Can't reach the server. Try again when this computer is online."

- **Where IT finds it:** the dashboard's **IT PIN** page (`/it-pin`, linked in the top bar) shows one 6-digit PIN for all PCs, when it changes and a live countdown. It is derived from a server-side secret (HMAC of the hour and a generation counter, like a TOTP code with a 1-hour step) and changes at the top of every hour in `DISPLAY_TIMEZONE`. **Change now** bumps the generation, so the PIN changes immediately; the next hour still rotates it as usual. `GET`/`POST /api/dashboard/it-pin` return/rotate it.
- **Secret:** `IT_PIN_SECRET` if set, otherwise a random 32-byte secret the server creates on first use and keeps in `it_pin_state`. It never leaves the server. Changing `IT_PIN_SECRET` changes every PIN.
- **Settings check:** `POST /api/agent/settings-unlock { "pin": "123456" }` with the device token: 200 `{ "ok": true }`, 401 bad token, 403 `wrong_pin`, 429 `too_many_attempts` (5 wrong PINs from a device within a minute). Only the current PIN is accepted. Each checked attempt is appended to `settings_unlock_attempts` and shown on the device page.
- **Server unreachable:** the app falls back to the recovery key (checked against the salted hash saved at IT setup or pushed by the server; see [Recovery key](#recovery-key-milestone-7) and [agent/README.md](agent/README.md)).
- **Accepted risk:** there is no dashboard login yet, so anyone who can open the dashboard can read the current PIN. This is fixed when staff login arrives.
- **Reset a PC:** delete `config.json` in the app data folder and run IT setup again.
