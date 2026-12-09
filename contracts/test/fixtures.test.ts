import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  formatErrors,
  validateAddressProofRequest,
  validateAddressProofResponse,
  validateBrandingResponse,
  validateEventsMessage,
  validateEventsRequest,
  validateLogsRequest,
  validateMeResponse,
  validateMoveResultRequest,
  validateOkResponse,
  validateRecoveryKeyAckRequest,
  validateLogsResponse,
  validateNetworkRequest,
  validateNetworkSnapshot,
  validateRegisterRequest,
  validateRequestComplete,
  validateRequestCompleteResponse,
  validateScanPayload,
  validateScansRequest,
  validateSettingsUnlockRequest,
  validateSettingsUnlockResponse,
  validateUpdateDownloadRequest,
  validateUserRequest,
} from "../index";

const fixtures = join(import.meta.dir, "..", "fixtures");
const load = (rel: string) => JSON.parse(readFileSync(join(fixtures, rel), "utf8"));
const files = (dir: string) => readdirSync(join(fixtures, dir)).filter((f) => f.endsWith(".json"));

describe("payload fixtures", () => {
  const names = files("payload");
  test("there is one per supported platform", () => {
    expect(names).toEqual(expect.arrayContaining(["windows-desktop.json", "macos-apple-silicon.json", "macos-intel.json"]));
  });
  for (const name of names) {
    test(`${name} matches scan-payload.v1`, () => {
      const ok = validateScanPayload(load(`payload/${name}`));
      expect(formatErrors(validateScanPayload.errors)).toEqual([]);
      expect(ok).toBe(true);
    });
    test(`${name} is accepted inside a scans request`, () => {
      const body = { scan_uuid: crypto.randomUUID(), scan_type: "manual", collected_at: new Date().toISOString(), payload: load(`payload/${name}`) };
      expect(validateScansRequest(body)).toBe(true);
    });
  }
});

describe("register fixtures", () => {
  for (const name of files("register")) {
    test(`${name} matches register.request`, () => {
      const ok = validateRegisterRequest(load(`register/${name}`));
      expect(formatErrors(validateRegisterRequest.errors)).toEqual([]);
      expect(ok).toBe(true);
    });
  }
});

describe("user fixtures", () => {
  for (const name of files("user")) {
    test(`${name} matches user.request`, () => {
      const ok = validateUserRequest(load(`user/${name}`));
      expect(formatErrors(validateUserRequest.errors)).toEqual([]);
      expect(ok).toBe(true);
    });
  }

  test("user.request needs the IT PIN, six digits", () => {
    const u = load("user/windows-desktop.json");
    for (const bad of [undefined, "12345", "abcdef", 483920]) {
      expect(validateUserRequest({ ...u, it_pin: bad })).toBe(false);
    }
  });

  test("user.request takes a confirm-details approval instead of the PIN", () => {
    const c = load("user/confirm-details.json");
    expect(validateUserRequest({ ...c, confirm: { ...c.confirm, approval: "short" } })).toBe(false);
    expect(validateUserRequest({ ...c, confirm: { ...c.confirm, request_id: "not-a-uuid" } })).toBe(false);
    expect(validateUserRequest({ ...c, confirm: { request_id: c.confirm.request_id } })).toBe(false);
    const { confirm: _, ...neither } = c;
    expect(validateUserRequest(neither)).toBe(false);
  });

  test("user.request needs the six detail fields and no policy flag", () => {
    const u = load("user/windows-desktop.json");
    expect(validateUserRequest({ ...u, policy_acknowledged: true })).toBe(false);
    delete u.department;
    expect(validateUserRequest(u)).toBe(false);
  });
});

describe("settings-unlock fixtures", () => {
  test("request.json matches settings-unlock.request", () => {
    expect(validateSettingsUnlockRequest(load("settings-unlock/request.json"))).toBe(true);
  });
  test("response.json matches settings-unlock.response", () => {
    expect(validateSettingsUnlockResponse(load("settings-unlock/response.json"))).toBe(true);
  });
  test("the PIN must be exactly six digits", () => {
    for (const pin of ["12345", "1234567", "12345a", "", " 123456"]) {
      expect(validateSettingsUnlockRequest({ pin })).toBe(false);
    }
    expect(validateSettingsUnlockRequest({ pin: "000000" })).toBe(true);
    expect(validateSettingsUnlockRequest({ pin: "123456", extra: 1 })).toBe(false);
  });
  test("the response is only ever ok: true", () => {
    expect(validateSettingsUnlockResponse({ ok: false })).toBe(false);
  });
});

describe("schema rules", () => {
  const base = () => load("payload/windows-desktop.json");

  test("omitted fields are rejected (null is required instead)", () => {
    const p = base();
    delete p.system.chip_name;
    expect(validateScanPayload(p)).toBe(false);
  });

  test("unknown fields are rejected", () => {
    const p = base();
    p.system.extra = "x";
    expect(validateScanPayload(p)).toBe(false);
  });

  test("schema_version must be 1", () => {
    const p = base();
    p.schema_version = 2;
    expect(validateScanPayload(p)).toBe(false);
  });

  test("MAC addresses must be upper-case and colon-separated", () => {
    const p = base();
    p.network.adapters[0].mac_address = "d0-8e-79-00-00-01";
    expect(validateScanPayload(p)).toBe(false);
  });

  test("register.request needs a six-digit IT PIN", () => {
    const r = load("register/windows-desktop.json");
    for (const bad of [undefined, "", "12345", "1234567", "abcdef"]) {
      expect(validateRegisterRequest({ ...r, it_pin: bad })).toBe(false);
    }
  });

  test("scans.request takes an optional six-digit it_pin", () => {
    const body = { scan_uuid: crypto.randomUUID(), scan_type: "manual", collected_at: "2026-10-20T07:00:00Z", payload: base() };
    expect(validateScansRequest(body)).toBe(true);
    expect(validateScansRequest({ ...body, it_pin: "483920" })).toBe(true);
    expect(validateScansRequest({ ...body, it_pin: "48392" })).toBe(false);
  });

  test("policy must be acknowledged to register", () => {
    const r = load("register/windows-desktop.json");
    r.user.policy_acknowledged = false;
    expect(validateRegisterRequest(r)).toBe(false);
  });
});

describe("network fixtures", () => {
  for (const name of files("network")) {
    test(`${name} matches network-snapshot and network.request`, () => {
      const body = load(`network/${name}`);
      expect(validateNetworkSnapshot(body)).toBe(true);
      expect(validateNetworkRequest(body)).toBe(true);
    });
  }

  test("needs every field; ssid and gateway may be null, connection_type is an enum", () => {
    const n = load("network/wifi.json");
    expect(validateNetworkSnapshot({ ...n, ssid: null, gateway: null })).toBe(true);
    expect(validateNetworkSnapshot({ ...n, connection_type: "cellular" })).toBe(false);
    expect(validateNetworkSnapshot({ ...n, mac_addresses: ["d0:8e:79:00:00:02"] })).toBe(false);
    const missing = { ...n };
    delete missing.ssid;
    expect(validateNetworkSnapshot(missing)).toBe(false);
    expect(validateNetworkSnapshot({ ...n, extra: 1 })).toBe(false);
  });
});

describe("events fixtures", () => {
  test("query carries agent_version", () => {
    expect(validateEventsRequest(load("events/query.json"))).toBe(true);
    expect(validateEventsRequest({})).toBe(false);
  });
  for (const name of files("events").filter((f) => !f.startsWith("query"))) {
    test(`${name} matches events.message`, () => {
      const ok = validateEventsMessage(load(`events/${name}`));
      expect(formatErrors(validateEventsMessage.errors)).toEqual([]);
      expect(ok).toBe(true);
    });
  }
  test("a request event needs a known type", () => {
    const m = load("events/request-scan-now.json");
    m.data.type = "reboot";
    expect(validateEventsMessage(m)).toBe(false);
  });
});

describe("recovery key and server move (M7)", () => {
  test("recovery_key carries a version and a PBKDF2 hash, never a key", () => {
    const m = load("events/recovery-key.json");
    expect(validateEventsMessage({ ...m, data: { ...m.data, key: "K7QM2XRP9WDFH4TN" } })).toBe(false);
    expect(validateEventsMessage({ ...m, data: { ...m.data, version: 0 } })).toBe(false);
    expect(validateEventsMessage({ ...m, data: { ...m.data, hash: { ...m.data.hash, algorithm: "sha1" } } })).toBe(false);
    expect(validateEventsMessage({ ...m, data: { ...m.data, hash: { ...m.data.hash, salt: "short" } } })).toBe(false);
  });
  test("server_moved needs an http(s) address without query", () => {
    const m = load("events/server-moved.json");
    for (const url of ["ftp://x", "http://", "http://host:3000/?a=1", "pcreader.local", "http://a b"]) {
      expect(validateEventsMessage({ ...m, data: { ...m.data, url } })).toBe(false);
    }
    expect(validateEventsMessage({ ...m, data: { ...m.data, url: "https://10.0.0.5:8443" } })).toBe(true);
    expect(validateEventsMessage({ ...m, data: { ...m.data, move_id: "x" } })).toBe(false);
  });
  test("ack, ok and me fixtures", () => {
    expect(validateRecoveryKeyAckRequest(load("recovery-key/ack.json"))).toBe(true);
    expect(validateRecoveryKeyAckRequest({ version: 0 })).toBe(false);
    expect(validateRecoveryKeyAckRequest({ version: "3" })).toBe(false);
    expect(validateOkResponse(load("recovery-key/ok.json"))).toBe(true);
    expect(validateMeResponse(load("me/response.json"))).toBe(true);
    expect(validateMeResponse({ device_id: "nope" })).toBe(false);
  });
  for (const name of files("move-result")) {
    test(`${name} matches move-result.request`, () => {
      const ok = validateMoveResultRequest(load(`move-result/${name}`));
      expect(formatErrors(validateMoveResultRequest.errors)).toEqual([]);
      expect(ok).toBe(true);
    });
  }
  test("a failed move needs a reason; a successful one has none", () => {
    const id = load("move-result/moved.json").move_id;
    expect(validateMoveResultRequest({ move_id: id, moved: false })).toBe(false);
    expect(validateMoveResultRequest({ move_id: id, moved: true, reason: "unreachable" })).toBe(false);
    expect(validateMoveResultRequest({ move_id: id, moved: false, reason: "other" })).toBe(false);
  });
});

describe("desktop updates (M8)", () => {
  test("the desktop app's query names the client and OS; the CLI's has neither", () => {
    expect(validateEventsRequest(load("events/query-desktop.json"))).toBe(true);
    const q = load("events/query-desktop.json");
    expect(validateEventsRequest({ ...q, client: "cli" })).toBe(false);
    expect(validateEventsRequest({ ...q, os: "linux" })).toBe(false);
    expect(validateEventsRequest({ agent_version: "0.2.0+abc1234" })).toBe(true);
  });
  test("update_available carries a semver version, the size and a lowercase SHA-256", () => {
    const m = load("events/update-available.json");
    for (const version of ["0.3", "v0.3.0", "0.3.0+abc1234", "01.2.3", "0.3.0-beta"]) {
      expect(validateEventsMessage({ ...m, data: { ...m.data, version } })).toBe(false);
    }
    expect(validateEventsMessage({ ...m, data: { ...m.data, size: 0 } })).toBe(false);
    expect(validateEventsMessage({ ...m, data: { ...m.data, size: 64 * 1024 * 1024 + 1 } })).toBe(false);
    expect(validateEventsMessage({ ...m, data: { ...m.data, sha256: m.data.sha256.toUpperCase() } })).toBe(false);
    expect(validateEventsMessage({ ...m, data: { ...m.data, url: "http://x/file.exe" } })).toBe(false);
  });
  test("update-download.request needs the version and the six-digit IT PIN", () => {
    const r = load("update-download/request.json");
    expect(formatErrors((validateUpdateDownloadRequest(r), validateUpdateDownloadRequest.errors))).toEqual([]);
    expect(validateUpdateDownloadRequest({ version: r.version })).toBe(false);
    expect(validateUpdateDownloadRequest({ ...r, pin: "12345" })).toBe(false);
    expect(validateUpdateDownloadRequest({ ...r, version: "latest" })).toBe(false);
    expect(validateUpdateDownloadRequest({ ...r, token: "x" })).toBe(false);
  });
});

describe("logs fixtures", () => {
  test("request.json matches logs.request and response.json matches logs.response", () => {
    expect(validateLogsRequest(load("logs/request.json"))).toBe(true);
    expect(validateLogsResponse(load("logs/response.json"))).toBe(true);
  });

  test("batches are 1 to 500 entries with known levels and categories", () => {
    const r = load("logs/request.json");
    const entry = r.entries[0];
    expect(validateLogsRequest({ entries: [] })).toBe(false);
    expect(validateLogsRequest({ entries: Array.from({ length: 500 }, (_, i) => ({ ...entry, local_entry_id: i + 1 })) })).toBe(true);
    expect(validateLogsRequest({ entries: Array.from({ length: 501 }, (_, i) => ({ ...entry, local_entry_id: i + 1 })) })).toBe(false);
    expect(validateLogsRequest({ entries: [{ ...entry, level: "debug" }] })).toBe(false);
    expect(validateLogsRequest({ entries: [{ ...entry, category: "other" }] })).toBe(false);
    expect(validateLogsRequest({ entries: [{ ...entry, local_entry_id: 0 }] })).toBe(false);
  });
});

describe("request-complete fixtures", () => {
  for (const name of files("request-complete")) {
    test(`${name} matches request-complete.request`, () => {
      const ok = validateRequestComplete(load(`request-complete/${name}`));
      expect(formatErrors(validateRequestComplete.errors)).toEqual([]);
      expect(ok).toBe(true);
    });
  }
  test("response is the request id and its final status", () => {
    expect(validateRequestCompleteResponse({ id: crypto.randomUUID(), status: "done" })).toBe(true);
    expect(validateRequestCompleteResponse({ id: crypto.randomUUID(), status: "pending" })).toBe(false);
  });
  test("result must be done or failed; scan_id must be a uuid", () => {
    expect(validateRequestComplete({ result: "pending" })).toBe(false);
    expect(validateRequestComplete({ result: "done", scan_id: "nope" })).toBe(false);
    expect(validateRequestComplete({})).toBe(false);
  });
});

describe("branding fixtures", () => {
  for (const name of files("branding")) {
    test(`${name} matches branding.response`, () => {
      const ok = validateBrandingResponse(load(`branding/${name}`));
      expect(formatErrors(validateBrandingResponse.errors)).toEqual([]);
      expect(ok).toBe(true);
    });
  }
  test("the logo url must be this server's logo path, the name must not be empty", () => {
    expect(validateBrandingResponse({ name: "", logo_url: null })).toBe(false);
    expect(validateBrandingResponse({ name: "X", logo_url: "https://evil.example/x.png" })).toBe(false);
    expect(validateBrandingResponse({ name: "X", logo_url: "/api/branding/logo?v=abc" })).toBe(false);
    expect(validateBrandingResponse({ name: "X" })).toBe(false);
  });
});

describe("address-proof fixtures", () => {
  test("request and response match their schemas", () => {
    expect(validateAddressProofRequest(load("address-proof/request.json"))).toBe(true);
    expect(validateAddressProofResponse(load("address-proof/response.json"))).toBe(true);
  });
  test("the nonce and proof are 64 lower-case hex digits; the request carries nothing else", () => {
    const r = load("address-proof/request.json");
    expect(validateAddressProofRequest({ ...r, nonce: r.nonce.toUpperCase() })).toBe(false);
    expect(validateAddressProofRequest({ ...r, nonce: "abc" })).toBe(false);
    expect(validateAddressProofRequest({ ...r, token: "pcr_x" })).toBe(false);
    expect(validateAddressProofRequest({ nonce: r.nonce })).toBe(false);
    expect(validateAddressProofResponse({ proof: "00" })).toBe(false);
  });
});

describe("location", () => {
  test("register and user take an optional location of 1-200 characters with something in it", () => {
    const r = load("register/windows-with-location.json");
    expect(validateRegisterRequest(load("register/windows-desktop.json"))).toBe(true);
    const u = load("user/with-location.json");
    for (const bad of ["", "   ", "x".repeat(201), null, 3]) {
      expect(validateRegisterRequest({ ...r, location: bad })).toBe(false);
      expect(validateUserRequest({ ...u, location: bad })).toBe(false);
    }
    expect(validateMeResponse({ device_id: load("me/response.json").device_id, location: null })).toBe(true);
  });
});
