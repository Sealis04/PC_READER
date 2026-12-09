# Location asked on the PC

Decided with the owner on 2026-12-09. Built in the planning session at the owner's request.

| Topic | Decision |
| --- | --- |
| Input | Free text, max 200 characters (same field as the dashboard's Location) |
| When | Required at sign-up in the desktop app; editable later in *Update my details* (IT PIN) and *Confirm my details* (IT's request) |
| Storage | `devices.location` through `inventory.ts` `setLocation`, so every change is in the device history ("Set on the PC at sign-up" / "Changed on the PC") |
| Overwrites | Form prefilled from `GET /api/agent/me` `location` (falls back to the value saved in `config.json` offline); the app sends `location` only when it was edited, so dashboard edits survive |
| Compatibility | `location` is optional in the contracts: older apps and the CLI send none and leave it unchanged |
| Out of scope | CLI flag, a pick list, autocomplete, a "no location" filter on `/devices` |

## Changes

- contracts: optional `location` on register and user requests, `location` on the me response, `UserResponse` type; fixtures `register/windows-with-location.json`, `user/with-location.json`.
- server: register, PUT user and GET me handlers; tests `test/location.test.ts`.
- agent: payload/api/app (`RegisterInput.Location`, `UpdateUser`/`ConfirmUser` take the location change, `CurrentLocation`, `config.Location`), `bound` form field, validation, `locationChange`, `CurrentLocation`; frontend field + "Location" row on My computer.
