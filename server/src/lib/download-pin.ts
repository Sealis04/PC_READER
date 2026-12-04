import { createHmac, randomBytes } from "node:crypto";
import { and, count, desc, eq, gte, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { downloadPinState, installerDownloadLog, type AppRelease } from "@/db/schema";
import { currentRelease, getRelease } from "@/lib/releases";
import { safeEqual, stepEndsAt, stepKey, truncatedCode } from "@/lib/step-pin";

// The download PIN (M8) of the public /download page, separate from the IT PIN: 6 digits from its own
// secret and generation, with a step of 1 (default), 8 or 24 hours chosen on /updates. A correct PIN buys
// a short-lived signed token for the current release; the file is fetched with that token, so the PIN is
// never part of a URL. Every PIN try and file fetch goes to the append-only installer_download_log (never
// the PIN or the token); 5 wrong PINs per minute per client IP are refused. The client IP can be spoofed
// when there is no proxy in front (local-only mode trusts X-Forwarded-For), so a second, global limit locks
// the whole page after 30 wrong PINs in 10 minutes from all callers together.

export const DOWNLOAD_PIN_DIGITS = 6;
export const STEP_HOURS = [1, 8, 24] as const;
export type StepHours = (typeof STEP_HOURS)[number];
export const MAX_WRONG_DOWNLOAD_PINS = 5;
export const DOWNLOAD_RATE_WINDOW_MS = 60_000;
export const MAX_WRONG_DOWNLOAD_PINS_GLOBAL = 30;
export const DOWNLOAD_LOCK_WINDOW_MS = 10 * 60 * 1000;
export const TOKEN_TTL_MS = 10 * 60 * 1000;

export const isStepHours = (v: unknown): v is StepHours => STEP_HOURS.includes(v as StepHours);

interface State {
  secret: string;
  generation: number;
  stepHours: StepHours;
}

async function loadState(db: Db): Promise<State> {
  await db.insert(downloadPinState).values({ id: 1, secret: randomBytes(32).toString("hex") }).onConflictDoNothing();
  const [row] = await db.select().from(downloadPinState).where(eq(downloadPinState.id, 1));
  return { secret: row.secret, generation: row.generation, stepHours: isStepHours(row.stepHours) ? row.stepHours : 1 };
}

export function deriveDownloadPin(secret: string, generation: number, stepHours: StepHours, now: Date): string {
  return truncatedCode(secret, `download:${stepHours}:${stepKey(now, stepHours)}:${generation}`, DOWNLOAD_PIN_DIGITS);
}

export interface CurrentDownloadPin {
  pin: string;
  expiresAt: Date;
  stepHours: StepHours;
}

export async function currentDownloadPin(db: Db, now = new Date()): Promise<CurrentDownloadPin> {
  const s = await loadState(db);
  return { pin: deriveDownloadPin(s.secret, s.generation, s.stepHours, now), expiresAt: stepEndsAt(now, s.stepHours), stepHours: s.stepHours };
}

// "New PIN now": the PIN changes at once; the step goes on as usual.
export async function rotateDownloadPin(db: Db, now = new Date()): Promise<CurrentDownloadPin> {
  await loadState(db);
  await db.update(downloadPinState).set({ generation: sql`${downloadPinState.generation} + 1`, rotatedAt: now }).where(eq(downloadPinState.id, 1));
  return currentDownloadPin(db, now);
}

export async function setDownloadPinStep(db: Db, stepHours: StepHours, now = new Date()): Promise<CurrentDownloadPin> {
  await loadState(db);
  await db.update(downloadPinState).set({ stepHours }).where(eq(downloadPinState.id, 1));
  return currentDownloadPin(db, now);
}

type Reason = (typeof installerDownloadLog.$inferInsert)["reason"];

async function log(db: Db, clientIp: string, success: boolean, reason: Reason, releaseId: string | null, now: Date): Promise<void> {
  await db.insert(installerDownloadLog).values({ releaseId, success, reason, clientIp, createdAt: now });
}

async function tooManyWrong(db: Db, clientIp: string, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - DOWNLOAD_RATE_WINDOW_MS);
  const [{ wrong }] = await db
    .select({ wrong: count() })
    .from(installerDownloadLog)
    .where(and(eq(installerDownloadLog.clientIp, clientIp), eq(installerDownloadLog.reason, "wrong_pin"), gte(installerDownloadLog.createdAt, since)));
  return wrong >= MAX_WRONG_DOWNLOAD_PINS;
}

// The global lock: while the last 10 minutes hold 30 or more wrong PINs (any caller), every PIN attempt is
// refused. It lifts when enough of them age out of the window, i.e. 10 minutes after the 30th newest one.
// Returns when it lifts, or null when the page is not locked. Refused attempts are logged as
// download_locked, not wrong_pin, so they do not extend the lock.
export async function downloadLockedUntil(db: Db, now = new Date()): Promise<Date | null> {
  const since = new Date(now.getTime() - DOWNLOAD_LOCK_WINDOW_MS);
  const rows = await db
    .select({ createdAt: installerDownloadLog.createdAt })
    .from(installerDownloadLog)
    .where(and(eq(installerDownloadLog.reason, "wrong_pin"), gte(installerDownloadLog.createdAt, since)))
    .orderBy(desc(installerDownloadLog.createdAt))
    .offset(MAX_WRONG_DOWNLOAD_PINS_GLOBAL - 1)
    .limit(1);
  if (rows.length === 0) return null;
  const until = new Date(rows[0].createdAt.getTime() + DOWNLOAD_LOCK_WINDOW_MS);
  return until > now ? until : null;
}

// Token: "<release id>.<expiry, unix ms>.<HMAC>", signed with the download PIN secret (so it is bound to
// one release and dies with a lost secret). Not stored anywhere.
function sign(secret: string, body: string): string {
  return createHmac("sha256", secret).update(`download-token:${body}`).digest("base64url");
}

export function makeToken(secret: string, releaseId: string, expiresAt: Date): string {
  const body = `${releaseId}.${expiresAt.getTime()}`;
  return `${body}.${sign(secret, body)}`;
}

export type TokenCheck = { ok: true; releaseId: string } | { ok: false; reason: "invalid_token" | "expired_token" };

export function checkToken(secret: string, token: string, now: Date): TokenCheck {
  const m = /^([0-9a-f-]{36})\.(\d{1,16})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!m || !safeEqual(sign(secret, `${m[1]}.${m[2]}`), m[3])) return { ok: false, reason: "invalid_token" };
  if (Number(m[2]) <= now.getTime()) return { ok: false, reason: "expired_token" };
  return { ok: true, releaseId: m[1] };
}

export type PinOutcome =
  | { ok: true; token: string; release: AppRelease; expiresAt: Date }
  | { ok: false; reason: "no_release" | "wrong_pin" | "too_many_attempts" }
  | { ok: false; reason: "download_locked"; lockedUntil: Date };

// POST /api/download: a correct PIN gives a 10-minute token for the current release.
export async function redeemDownloadPin(db: Db, pin: unknown, clientIp: string, now = new Date()): Promise<PinOutcome> {
  const release = await currentRelease(db);
  if (!release) {
    await log(db, clientIp, false, "no_release", null, now);
    return { ok: false, reason: "no_release" };
  }
  const lockedUntil = await downloadLockedUntil(db, now);
  if (lockedUntil) {
    await log(db, clientIp, false, "download_locked", release.id, now);
    return { ok: false, reason: "download_locked", lockedUntil };
  }
  if (await tooManyWrong(db, clientIp, now)) {
    await log(db, clientIp, false, "too_many_attempts", release.id, now);
    return { ok: false, reason: "too_many_attempts" };
  }
  const s = await loadState(db);
  const typed = typeof pin === "string" ? pin.trim() : "";
  if (!safeEqual(deriveDownloadPin(s.secret, s.generation, s.stepHours, now), typed)) {
    await log(db, clientIp, false, "wrong_pin", release.id, now);
    return { ok: false, reason: "wrong_pin" };
  }
  await log(db, clientIp, true, "pin_accepted", release.id, now);
  const expiresAt = new Date(now.getTime() + TOKEN_TTL_MS);
  return { ok: true, token: makeToken(s.secret, release.id, expiresAt), release, expiresAt };
}

export type FileOutcome = { ok: true; release: AppRelease } | { ok: false; reason: "invalid_token" | "expired_token" | "release_changed" };

// GET /api/download/file: the token must be valid, unexpired and for the release that is still current.
export async function redeemDownloadToken(db: Db, token: unknown, clientIp: string, now = new Date()): Promise<FileOutcome> {
  const s = await loadState(db);
  const check = typeof token === "string" ? checkToken(s.secret, token, now) : ({ ok: false, reason: "invalid_token" } as const);
  if (!check.ok) {
    await log(db, clientIp, false, check.reason, null, now);
    return check;
  }
  const [release, current] = await Promise.all([getRelease(db, check.releaseId), currentRelease(db)]);
  if (!release || current?.id !== release.id) {
    await log(db, clientIp, false, "release_changed", release?.id ?? null, now);
    return { ok: false, reason: "release_changed" };
  }
  await log(db, clientIp, true, "file_sent", release.id, now);
  return { ok: true, release };
}
