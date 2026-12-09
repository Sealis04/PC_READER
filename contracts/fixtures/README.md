# Fixtures

All values are **invented samples** (serial numbers contain `SAMPLE`, MAC addresses use made-up suffixes). Replace raw captures with real ones from `pcreader capture-raw` during the real-machine test, then update the matching payload fixture.

- `payload/` — complete scan payloads (schema v1). `windows-desktop.json` is the expected parser output for `raw/windows/`, `macos-apple-silicon.json` for `raw/macos/`.
- `register/`, `user/` — sample `POST /register` and `PUT /user` bodies. They carry `it_pin`, the hourly IT PIN, except `user/confirm-details.json`, which carries the approval code of IT's "confirm details" request instead.
- `network/`, `events/`, `logs/`, `request-complete/`, `settings-unlock/` — sample bodies for `POST /network`, the `GET /events` stream (query + messages), `POST /logs` (request and response) and `POST /requests/{id}/complete`, `POST /settings-unlock`. `branding/` — `GET /api/branding` responses (public; the desktop app reads them). M7: `events/recovery-key.json` and `events/server-moved.json` (stream messages; `recovery-key.json` is the real hash of the sample key `K7QM-2XRP-9WDF-H4TN`, normalized, so both sides can check their PBKDF2 matches), `recovery-key/` (`POST /recovery-key/ack` body and its `{ ok: true }` reply), `me/` (`GET /me` reply), `move-result/` (`POST /move-result` bodies).
- M8: `events/query-desktop.json` (the desktop app's stream query: `client`, `os`), `events/update-available.json` (stream message), `update-download/` (`POST /api/agent/update/download` body: version + IT PIN; the reply is the file).
- Location: `register/windows-with-location.json` and `user/with-location.json` carry the optional `location` the desktop app sends; the other register and user samples have none, like older apps. `me/response.json` includes it.
- Offline address change: `address-proof/` (`POST /api/agent/address-proof` body and reply). `response.json` is the real proof for the sample token `pcr_SAMPLE-token-for-address-proof`, so both sides can check their HMAC matches.
- `raw/windows/` — output of `Get-CimInstance <Class> | Select-Object <props> | ConvertTo-Json`, one file per class, plus `netsh-wlan.txt`.
- `raw/macos/` — output of `system_profiler -json <DataType>` and plain-text command output (`sysctl`, `sw_vers`, `scutil`, `networksetup`, `df`, `route`).
