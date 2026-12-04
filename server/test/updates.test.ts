import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { validateEventsMessage, type RegisterResponse } from "@pcreader/contracts";
import { eq } from "drizzle-orm";
import { closeDb, getDb } from "@/db";
import { devices, downloadPinState, installerDownloadLog, settingsUnlockAttempts } from "@/db/schema";
import { handleRegister } from "@/lib/agent/register";
import { handleUpdateDownload } from "@/lib/agent/update";
import { handleDownloadFile, handleDownloadPin } from "@/lib/download";
import {
  checkToken,
  currentDownloadPin,
  deriveDownloadPin,
  DOWNLOAD_LOCK_WINDOW_MS,
  downloadLockedUntil,
  makeToken,
  MAX_WRONG_DOWNLOAD_PINS_GLOBAL,
  redeemDownloadPin,
  rotateDownloadPin,
  setDownloadPinStep,
  TOKEN_TTL_MS,
} from "@/lib/download-pin";
import { handleListReleases, handleSetDownloadPinStep, handleUploadRelease } from "@/lib/dashboard-updates";
import { clientIp } from "@/lib/it-pin";
import { pcHashForCurrent } from "@/lib/recovery-key";
import { compareSemver, currentRelease, isBehind, isVersionBehind, MAX_RELEASE_BYTES, parseSemver, versionSummary } from "@/lib/releases";
import { listDevices } from "@/lib/queries";
import { auth, jsonRequest, prepareDatabase, registerFixture, resetDatabase, Stream, testPin } from "./helpers";

beforeAll(prepareDatabase);
beforeEach(resetDatabase);
afterAll(closeDb);

const db = () => getDb();

// A PIN that is certainly not the current one.
const wrongPin = (right: string) => (right === "000000" ? "111111" : "000000");

// A tiny fake setup: "MZ" header plus filler.
const exe = (fill = "setup", size = 4096) => {
  const b = Buffer.alloc(size, fill);
  b[0] = 0x4d;
  b[1] = 0x5a;
  return b;
};
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

function uploadRequest(version: string | null, bytes: Uint8Array, pin: string | null = testPin(), ip = "10.0.0.9"): Request {
  const headers: Record<string, string> = { "content-type": "application/octet-stream", "x-forwarded-for": ip };
  if (version !== null) headers["x-release-version"] = version;
  if (pin !== null) headers["x-it-pin"] = pin;
  return new Request("http://localhost/api/dashboard/releases", { method: "POST", headers, body: bytes as Uint8Array<ArrayBuffer> });
}
const upload = (version: string | null, bytes: Uint8Array = exe(), pin?: string | null, ip?: string) => handleUploadRelease(uploadRequest(version, bytes, pin, ip), db());

async function registerDevice(fixture = "windows-desktop"): Promise<{ token: string; deviceId: string }> {
  const res = await handleRegister(jsonRequest("/api/agent/register", { ...registerFixture(fixture), device_uuid: crypto.randomUUID() }), db());
  const b = (await res.json()) as RegisterResponse;
  const current = await pcHashForCurrent(db());
  await db().update(devices).set({ recoveryKeyVersion: current!.version }).where(eq(devices.id, b.device_id));
  return { token: b.device_token, deviceId: b.device_id };
}

const install = (token: string, body: unknown) => handleUpdateDownload(jsonRequest("/api/agent/update/download", body, auth(token)), db());

describe("versions", () => {
  test("semver, with +build metadata ignored", () => {
    expect(parseSemver("0.3.0")).toEqual([0, 3, 0]);
    expect(parseSemver("0.2.0+abc1234")).toEqual([0, 2, 0]);
    expect(parseSemver(" 1.10.2 ")).toEqual([1, 10, 2]);
    for (const bad of [null, "", "0.1.0-dev", "v0.3.0", "0.3", "01.2.3", "junk"]) expect(parseSemver(bad)).toBeNull();
    expect(compareSemver([0, 10, 0], [0, 9, 9])).toBe(1);
    expect(compareSemver([1, 0, 0], [1, 0, 0])).toBe(0);
  });
  test("behind = older, unknown or unparseable", () => {
    expect(isVersionBehind("0.2.0+abc1234", "0.3.0")).toBe(true);
    expect(isVersionBehind("0.3.0+abc1234", "0.3.0")).toBe(false);
    expect(isVersionBehind("0.4.0", "0.3.0")).toBe(false);
    expect(isVersionBehind("0.1.0-dev", "0.3.0")).toBe(true);
    expect(isVersionBehind(null, "0.3.0")).toBe(true);
  });
  test("only the Windows desktop app is offered updates", () => {
    const r = { version: "0.3.0" };
    expect(isBehind({ agentVersion: "0.2.0", agentClient: "desktop", agentOs: "windows" }, r)).toBe(true);
    expect(isBehind({ agentVersion: "0.2.0", agentClient: "desktop", agentOs: "darwin" }, r)).toBe(false);
    expect(isBehind({ agentVersion: "0.2.0", agentClient: null, agentOs: null }, r)).toBe(false);
    expect(isBehind({ agentVersion: "0.3.0", agentClient: "desktop", agentOs: "windows" }, r)).toBe(false);
    expect(isBehind({ agentVersion: "0.2.0", agentClient: "desktop", agentOs: "windows" }, null)).toBe(false);
  });
});

describe("uploading a release", () => {
  test("stores it with size, SHA-256 and filename; the newest version is current", async () => {
    const bytes = exe("a");
    const res = await upload("0.3.0", bytes);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ version: "0.3.0", size: bytes.length, sha256: sha(bytes), filename: "PC_READER-setup-0.3.0.exe", platform: "windows" });
    expect((await upload("0.10.0", exe("b"))).status).toBe(201);
    expect((await currentRelease(db()))!.version).toBe("0.10.0");
    const list = (await (await handleListReleases(db())).json()) as Array<{ version: string }>;
    expect(list.map((r) => r.version)).toEqual(["0.10.0", "0.3.0"]);
    const attempts = await db().select().from(settingsUnlockAttempts).where(eq(settingsUnlockAttempts.method, "upload_release"));
    expect(attempts.map((a) => a.success)).toEqual([true, true]);
  });
  test("the version must be valid and higher than the current one", async () => {
    expect((await upload("0.3.0")).status).toBe(201);
    expect((await upload("0.3.0")).status).toBe(409);
    expect((await upload("0.2.9")).status).toBe(409);
    for (const bad of [null, "0.4", "v0.4.0", "0.4.0+abc", "0.4.0-beta"]) expect((await upload(bad)).status).toBe(400);
    expect((await handleListReleases(db()).then((r) => r.json())).length).toBe(1);
  });
  test("the file must be a Windows program of at most 64 MB", async () => {
    expect((await upload("0.3.0", Buffer.from("#!/bin/sh\necho hi"))).status).toBe(400);
    expect((await upload("0.3.0", new Uint8Array())).status).toBe(400);
    const big = exe("x", MAX_RELEASE_BYTES + 1);
    expect((await upload("0.3.0", big)).status).toBe(413);
    expect(await currentRelease(db())).toBeNull();
  });
  test("needs the IT PIN: 403, then 429 after five wrong tries", async () => {
    const wrong = wrongPin(testPin());
    expect((await upload("0.3.0", exe(), null)).status).toBe(403);
    for (let i = 0; i < 4; i++) expect((await upload("0.3.0", exe(), wrong)).status).toBe(403);
    expect((await upload("0.3.0", exe(), testPin())).status).toBe(429);
    expect(await currentRelease(db())).toBeNull();
  });
});

describe("update_available on the events stream", () => {
  test("sent on connect to a Windows desktop app that is behind", async () => {
    await upload("0.3.0", exe("c"));
    const { token } = await registerDevice();
    const s = await Stream.open(token, "0.2.0+abc1234", { client: "desktop", os: "windows" });
    expect((await s.next()).event).toBe("hello");
    const msg = await s.next();
    expect(validateEventsMessage(msg)).toBe(true);
    expect(msg).toEqual({ event: "update_available", data: { version: "0.3.0", size: 4096, sha256: sha(exe("c")) } });
    await s.close();
  });

  test("not sent to the CLI, a Mac, or an app that is up to date", async () => {
    await upload("0.3.0");
    const { token } = await registerDevice();
    for (const [version, extra] of [
      ["0.2.0", {}],
      ["0.2.0", { client: "desktop", os: "darwin" }],
      ["0.3.0+abc1234", { client: "desktop", os: "windows" }],
    ] as const) {
      const s = await Stream.open(token, version, extra);
      expect((await s.next()).event).toBe("hello");
      await expect(s.next(300)).rejects.toThrow("timed out");
      await s.close();
    }
  });

  test("broadcast to open streams on upload, only to those behind", async () => {
    const a = await registerDevice();
    const b = await registerDevice("macos-apple-silicon");
    const win = await Stream.open(a.token, "0.3.0", { client: "desktop", os: "windows" });
    const mac = await Stream.open(b.token, "0.3.0", { client: "desktop", os: "darwin" });
    await win.next();
    await mac.next();
    expect((await upload("0.4.0", exe("d"))).status).toBe(201);
    const msg = await win.next();
    expect(msg.event).toBe("update_available");
    expect((msg.data as { version: string }).version).toBe("0.4.0");
    await expect(mac.next(300)).rejects.toThrow("timed out");
    await win.close();
    await mac.close();
  });
});

describe("POST /api/agent/update/download", () => {
  test("serves the current setup with Content-Length and X-Content-SHA256 after the IT PIN", async () => {
    const bytes = exe("e");
    await upload("0.3.0", bytes);
    const { token, deviceId } = await registerDevice();
    const res = await install(token, { version: "0.3.0", pin: testPin() });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe(String(bytes.length));
    expect(res.headers.get("x-content-sha256")).toBe(sha(bytes));
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);
    const [attempt] = await db().select().from(settingsUnlockAttempts).where(eq(settingsUnlockAttempts.method, "install_update"));
    expect(attempt).toMatchObject({ deviceId, success: true });
  });
  test("wrong PIN 403 then 429; 401 without a token; 400 bad body", async () => {
    await upload("0.3.0");
    const { token } = await registerDevice();
    const wrong = wrongPin(testPin());
    for (let i = 0; i < 5; i++) expect((await install(token, { version: "0.3.0", pin: wrong })).status).toBe(403);
    expect((await install(token, { version: "0.3.0", pin: testPin() })).status).toBe(429);
    expect((await install("nope", { version: "0.3.0", pin: testPin() })).status).toBe(401);
    expect((await install(token, { version: "0.3.0" })).status).toBe(400);
  });
  test("404 with no release, 409 when the version is no longer current", async () => {
    const { token } = await registerDevice();
    expect((await install(token, { version: "0.3.0", pin: testPin() })).status).toBe(404);
    await upload("0.3.0");
    await upload("0.4.0");
    const res = await install(token, { version: "0.3.0", pin: testPin() });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("conflict");
  });
});

describe("download PIN", () => {
  test("changes with the step (1, 8 or 24 hours, local time) and with New PIN now", async () => {
    // 2026-12-04 09:10 and 15:50 in Asia/Manila (UTC+8) fall in the same 8-hour step, not the same hour.
    const nine = new Date("2026-12-04T01:10:00Z");
    const fourPm = new Date("2026-12-04T07:50:00Z");
    const first = await currentDownloadPin(db(), nine);
    expect(first.stepHours).toBe(1);
    expect(first.expiresAt.toISOString()).toBe("2026-12-04T02:00:00.000Z");
    await setDownloadPinStep(db(), 8);
    const a = await currentDownloadPin(db(), nine);
    const b = await currentDownloadPin(db(), fourPm);
    expect(a.pin).toBe(b.pin);
    expect(a.expiresAt.toISOString()).toBe("2026-12-04T08:00:00.000Z");
    await setDownloadPinStep(db(), 24);
    expect((await currentDownloadPin(db(), nine)).expiresAt.toISOString()).toBe("2026-12-04T16:00:00.000Z");
    const before = (await currentDownloadPin(db(), nine)).pin;
    const after = await rotateDownloadPin(db(), nine);
    expect(after.pin).not.toBe(before);
    expect(after.pin).toMatch(/^\d{6}$/);
  });
  test("is not the IT PIN, and the step can only be 1, 8 or 24", async () => {
    const [state] = await db().select().from(downloadPinState);
    expect(state).toBeUndefined();
    const { pin } = await currentDownloadPin(db());
    const [row] = await db().select().from(downloadPinState);
    expect(deriveDownloadPin(row.secret, 0, 1, new Date())).toBe(pin);
    expect(deriveDownloadPin("test-it-pin-secret", 0, 1, new Date())).not.toBe(testPin());
    const put = (step: unknown) => handleSetDownloadPinStep(new Request("http://localhost/api/dashboard/download-pin", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ step_hours: step }) }), db());
    expect((await put(8)).status).toBe(200);
    for (const bad of [2, "8", null]) expect((await put(bad)).status).toBe(400);
    expect((await currentDownloadPin(db())).stepHours).toBe(8);
  });
});

describe("public installer download", () => {
  const pinRequest = (pin: unknown, ip = "203.0.113.7") => handleDownloadPin(jsonRequest("/api/download", { pin }, { "x-forwarded-for": ip }), db());
  const fileRequest = (url: string, ip = "203.0.113.7") => handleDownloadFile(new Request(`http://localhost${url}`, { headers: { "x-forwarded-for": ip } }), db());
  const logRows = () => db().select().from(installerDownloadLog).orderBy(installerDownloadLog.createdAt);

  test("no installer yet: 404, logged", async () => {
    const res = await pinRequest((await currentDownloadPin(db())).pin);
    expect(res.status).toBe(404);
    expect((await logRows()).map((r) => r.reason)).toEqual(["no_release"]);
  });

  test("PIN → token → file; every step logged without the PIN or token", async () => {
    const bytes = exe("f");
    await upload("0.3.0", bytes);
    const { pin } = await currentDownloadPin(db());
    const res = await pinRequest(pin);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string; version: string; filename: string; sha256: string };
    expect(body).toMatchObject({ version: "0.3.0", filename: "PC_READER-setup-0.3.0.exe", sha256: sha(bytes) });
    expect(body.url).toStartWith("/api/download/file?token=");
    const file = await fileRequest(body.url);
    expect(file.status).toBe(200);
    expect(file.headers.get("content-disposition")).toBe('attachment; filename="PC_READER-setup-0.3.0.exe"');
    expect(file.headers.get("x-content-sha256")).toBe(sha(bytes));
    expect(Buffer.from(await file.arrayBuffer()).equals(bytes)).toBe(true);
    const rows = await logRows();
    expect(rows.map((r) => [r.reason, r.success, r.clientIp])).toEqual([
      ["pin_accepted", true, "203.0.113.7"],
      ["file_sent", true, "203.0.113.7"],
    ]);
    expect(JSON.stringify(rows)).not.toContain(pin);
  });

  test("5 wrong PINs per minute per client IP, then 429 even for the right one; other IPs unaffected", async () => {
    await upload("0.3.0");
    const { pin } = await currentDownloadPin(db());
    for (let i = 0; i < 5; i++) expect((await pinRequest(wrongPin(pin))).status).toBe(403);
    expect((await pinRequest(pin)).status).toBe(429);
    expect((await pinRequest(pin, "198.51.100.1")).status).toBe(200);
    const reasons = (await logRows()).map((r) => r.reason);
    expect(reasons.filter((r) => r === "wrong_pin")).toHaveLength(5);
    expect(reasons).toContain("too_many_attempts");
  });

  test("rotating X-Forwarded-For dodges the per-IP limit but not the global one: 30 wrong PINs in 10 minutes lock the page", async () => {
    await upload("0.3.0");
    const { pin } = await currentDownloadPin(db());
    // Each spoofed address stays under the per-IP limit (4 wrong each), so only the global cap can stop it.
    for (let i = 0; i < MAX_WRONG_DOWNLOAD_PINS_GLOBAL; i++) {
      expect((await pinRequest(wrongPin(pin), `10.9.${Math.floor(i / 4)}.1`)).status).toBe(403);
    }
    expect(await downloadLockedUntil(db())).not.toBeNull();
    // Locked for everyone, the right PIN and fresh addresses included.
    for (const ip of ["192.0.2.50", "198.51.100.9", "unknown"]) {
      const res = await pinRequest(pin, ip);
      expect(res.status).toBe(429);
      const body = (await res.json()) as { error: string; message: string; locked_until: string };
      expect(body.error).toBe("download_locked");
      expect(body.message).toMatch(/^The download page is locked for (9|10) min after too many wrong PINs$/);
      expect(new Date(body.locked_until).getTime()).toBeGreaterThan(Date.now() + DOWNLOAD_LOCK_WINDOW_MS - 60_000);
    }
    const rows = await logRows();
    expect(rows.filter((r) => r.reason === "wrong_pin")).toHaveLength(MAX_WRONG_DOWNLOAD_PINS_GLOBAL);
    expect(rows.filter((r) => r.reason === "download_locked").map((r) => [r.success, r.clientIp])).toEqual([
      [false, "192.0.2.50"],
      [false, "198.51.100.9"],
      [false, "unknown"],
    ]);
    expect(JSON.stringify(rows)).not.toContain(pin);
  });

  test("the global lock lifts 10 minutes after the 30th newest wrong PIN; refused tries do not extend it", async () => {
    await upload("0.3.0");
    const t0 = new Date("2026-12-04T02:00:00Z");
    const at = (ms: number) => new Date(t0.getTime() + ms);
    // 30 wrong PINs, one second apart, each from its own spoofed address.
    for (let i = 0; i < MAX_WRONG_DOWNLOAD_PINS_GLOBAL; i++) {
      expect(await redeemDownloadPin(db(), "000000x", `10.8.0.${i}`, at(i * 1000))).toEqual({ ok: false, reason: "wrong_pin" });
    }
    const first = at(0);
    const unlock = new Date(first.getTime() + DOWNLOAD_LOCK_WINDOW_MS);
    expect(await downloadLockedUntil(db(), at(29_000))).toEqual(unlock);
    // Refused attempts during the lock (logged as download_locked) leave it where it was.
    for (let i = 0; i < 5; i++) {
      const out = await redeemDownloadPin(db(), "123456", "10.8.1.1", at(60_000 + i * 1000));
      expect(out).toMatchObject({ ok: false, reason: "download_locked", lockedUntil: unlock });
    }
    expect(await downloadLockedUntil(db(), new Date(unlock.getTime() - 1))).toEqual(unlock);
    expect(await downloadLockedUntil(db(), unlock)).toBeNull();
    const pin = (await currentDownloadPin(db(), unlock)).pin;
    expect((await redeemDownloadPin(db(), pin, "10.8.1.1", unlock)).ok).toBe(true);
    // 29 wrong PINs in a later window (the earlier ones have aged out) are not enough.
    const later = at(DOWNLOAD_LOCK_WINDOW_MS * 3);
    for (let i = 0; i < MAX_WRONG_DOWNLOAD_PINS_GLOBAL - 1; i++) await redeemDownloadPin(db(), "000000x", `10.7.0.${i}`, later);
    expect(await downloadLockedUntil(db(), later)).toBeNull();
  });

  test("tampered, expired or outdated tokens send the browser back to /download", async () => {
    await upload("0.3.0");
    const { url } = (await (await pinRequest((await currentDownloadPin(db())).pin)).json()) as { url: string };
    const token = decodeURIComponent(url.split("token=")[1]);
    const tampered = token.slice(0, -1) + (token.endsWith("A") ? "B" : "A");
    let res = await fileRequest(`/api/download/file?token=${encodeURIComponent(tampered)}`);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/download?error=invalid_token");
    expect((await fileRequest("/api/download/file")).headers.get("location")).toBe("/download?error=invalid_token");

    const [row] = await db().select().from(downloadPinState);
    const release = (await currentRelease(db()))!;
    const old = makeToken(row.secret, release.id, new Date(Date.now() - 1));
    res = await fileRequest(`/api/download/file?token=${encodeURIComponent(old)}`);
    expect(res.headers.get("location")).toBe("/download?error=expired_token");

    await upload("0.4.0");
    res = await fileRequest(url);
    expect(res.headers.get("location")).toBe("/download?error=release_changed");
    expect((await logRows()).filter((r) => !r.success).map((r) => r.reason)).toEqual(["invalid_token", "invalid_token", "expired_token", "release_changed"]);
  });

  test("tokens last 10 minutes and are bound to their release", () => {
    const now = new Date("2026-12-04T01:00:00Z");
    const id = crypto.randomUUID();
    const t = makeToken("s", id, new Date(now.getTime() + TOKEN_TTL_MS));
    expect(checkToken("s", t, now)).toEqual({ ok: true, releaseId: id });
    expect(checkToken("s", t, new Date(now.getTime() + TOKEN_TTL_MS))).toEqual({ ok: false, reason: "expired_token" });
    expect(checkToken("other", t, now)).toEqual({ ok: false, reason: "invalid_token" });
    expect(checkToken("s", t.replace(id, crypto.randomUUID()), now)).toEqual({ ok: false, reason: "invalid_token" });
  });
});

describe("client IP behind the tunnel", () => {
  const req = (headers: Record<string, string>) => new Request("http://localhost/", { headers });
  test("CLIENT_IP_HEADER picks the header; without it, X-Forwarded-For as before", () => {
    const saved = process.env.CLIENT_IP_HEADER;
    try {
      delete process.env.CLIENT_IP_HEADER;
      expect(clientIp(req({ "x-forwarded-for": "10.0.0.1, 172.16.0.1", "cf-connecting-ip": "203.0.113.5" }))).toBe("10.0.0.1");
      process.env.CLIENT_IP_HEADER = "CF-Connecting-IP";
      expect(clientIp(req({ "x-forwarded-for": "10.0.0.1", "cf-connecting-ip": " 203.0.113.5 " }))).toBe("203.0.113.5");
      // A PC on the LAN address has no Cloudflare header: today's behaviour.
      expect(clientIp(req({ "x-forwarded-for": "10.0.0.1" }))).toBe("10.0.0.1");
      expect(clientIp(req({}))).toBe("unknown");
      process.env.CLIENT_IP_HEADER = "x-forwarded-for";
      expect(clientIp(req({ "x-forwarded-for": "1.1.1.1, 10.0.0.1" }))).toBe("10.0.0.1");
    } finally {
      if (saved === undefined) delete process.env.CLIENT_IP_HEADER;
      else process.env.CLIENT_IP_HEADER = saved;
    }
  });
});

describe("devices by version", () => {
  test("registered Windows PCs grouped by version; out of date = behind the current release", async () => {
    const a = await registerDevice();
    const b = await registerDevice();
    await registerDevice("macos-apple-silicon");
    await db().update(devices).set({ agentVersion: "0.2.0+abc1234" }).where(eq(devices.id, a.deviceId));
    await db().update(devices).set({ agentVersion: "0.3.0" }).where(eq(devices.id, b.deviceId));
    expect((await versionSummary(db(), null)).outOfDate).toBe(0);
    await upload("0.3.0");
    const s = await versionSummary(db(), await currentRelease(db()));
    expect(s.outOfDate).toBe(1);
    expect(s.versions).toEqual([
      { version: "0.3.0", count: 1, outOfDate: false },
      { version: "0.2.0+abc1234", count: 1, outOfDate: true },
    ]);
    const rows = await listDevices(db(), { updateBehind: "0.3.0" });
    expect(rows.map((r) => r.id)).toEqual([a.deviceId]);
  });
});
