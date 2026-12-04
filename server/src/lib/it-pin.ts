import { createHmac, randomBytes } from "node:crypto";
import { and, count, desc, eq, gte, isNull, sql } from "drizzle-orm";
import type { Db } from "@/db";
import { itPinState, settingsUnlockAttempts, type SettingsUnlockAttempt } from "@/db/schema";
import { errorResponse } from "@/lib/http";
import { safeEqual, stepEndsAt, stepKey, truncatedCode } from "@/lib/step-pin";

// The IT PIN: 6 digits from HMAC(secret, local hour + generation), like TOTP with a 1-hour step.
// The hour is read in DISPLAY_TIMEZONE, so the PIN changes at the top of the hour there. "Change
// now" bumps the generation, which changes the PIN until the next hour boundary and beyond.
// Only the current PIN is valid; PC clocks play no part because the server does the check.

export const PIN_DIGITS = 6;
export const MAX_WRONG_PER_WINDOW = 5;
export const RATE_WINDOW_MS = 60_000;

// The next top of the hour in the display time zone.
export function expiresAt(now: Date): Date {
  return stepEndsAt(now, 1);
}

export function derivePin(secret: string, generation: number, now: Date): string {
  return truncatedCode(secret, `${stepKey(now, 1)}:${generation}`, PIN_DIGITS);
}

// The one state row; created with a random secret on first use. IT_PIN_SECRET, when set, replaces
// the stored secret (the stored one is then simply not used).
async function loadState(db: Db): Promise<{ secret: string; generation: number; rotatedAt: Date }> {
  await db.insert(itPinState).values({ id: 1, secret: randomBytes(32).toString("hex") }).onConflictDoNothing();
  const [row] = await db.select().from(itPinState).where(eq(itPinState.id, 1));
  return { secret: process.env.IT_PIN_SECRET || row.secret, generation: row.generation, rotatedAt: row.rotatedAt };
}

export interface CurrentPin {
  pin: string;
  expiresAt: Date;
}

export async function currentPin(db: Db, now = new Date()): Promise<CurrentPin> {
  const s = await loadState(db);
  return { pin: derivePin(s.secret, s.generation, now), expiresAt: expiresAt(now) };
}

// Dashboard "Change now": the PIN changes immediately; the next hour still rotates as usual.
export async function rotateNow(db: Db, now = new Date()): Promise<CurrentPin> {
  await loadState(db);
  await db
    .update(itPinState)
    .set({ generation: sql`${itPinState.generation} + 1`, rotatedAt: now })
    .where(eq(itPinState.id, 1));
  return currentPin(db, now);
}

export type VerifyResult = "ok" | "wrong_pin" | "too_many_attempts";

export type PinMethod = "hourly_pin" | "register" | "update_details" | "manual_scan" | "confirm_details" | "reveal_secret" | "set_secret" | "reveal_recovery_key" | "rotate_recovery_key" | "server_move" | "upload_release" | "install_update";

export const PIN_METHOD_LABEL: Record<PinMethod, string> = {
  hourly_pin: "Settings",
  register: "Signup",
  update_details: "Update my details",
  manual_scan: "Report now",
  confirm_details: "Confirm details (IT request)",
  reveal_secret: "Reveal secret field",
  set_secret: "Change secret field",
  reveal_recovery_key: "Show recovery key",
  rotate_recovery_key: "New recovery key",
  server_move: "Move server",
  upload_release: "Upload app update",
  install_update: "Install app update",
};

// Who is trying: a registered device (all its methods share one limit), or, at signup when there is
// no device yet, a client IP.
export type PinSubject = { deviceId: string } | { deviceId: null; clientIp: string };

// Whether the subject has MAX_WRONG_PER_WINDOW wrong tries in the last minute.
export async function tooManyWrong(db: Db, subject: PinSubject, now = new Date()): Promise<boolean> {
  const since = new Date(now.getTime() - RATE_WINDOW_MS);
  const scope =
    subject.deviceId !== null
      ? eq(settingsUnlockAttempts.deviceId, subject.deviceId)
      : and(isNull(settingsUnlockAttempts.deviceId), eq(settingsUnlockAttempts.clientIp, subject.clientIp));
  const [{ wrong }] = await db
    .select({ wrong: count() })
    .from(settingsUnlockAttempts)
    .where(and(scope, eq(settingsUnlockAttempts.success, false), gte(settingsUnlockAttempts.attemptedAt, since)));
  return wrong >= MAX_WRONG_PER_WINDOW;
}

export async function recordAttempt(db: Db, subject: PinSubject, success: boolean, method: PinMethod, now = new Date()): Promise<void> {
  await db.insert(settingsUnlockAttempts).values({
    deviceId: subject.deviceId,
    clientIp: subject.deviceId === null ? subject.clientIp : null,
    attemptedAt: now,
    success,
    method,
  });
}

// Checks a typed PIN and records the attempt. A subject with MAX_WRONG_PER_WINDOW wrong tries in the
// last minute is refused (and not recorded again) until the oldest of them ages out.
export async function verifyPin(db: Db, subject: PinSubject | string, pin: string, method: PinMethod = "hourly_pin", now = new Date()): Promise<VerifyResult> {
  const who: PinSubject = typeof subject === "string" ? { deviceId: subject } : subject;
  if (await tooManyWrong(db, who, now)) return "too_many_attempts";

  const s = await loadState(db);
  const success = safeEqual(derivePin(s.secret, s.generation, now), pin);
  await recordAttempt(db, who, success, method, now);
  return success ? "ok" : "wrong_pin";
}

// IT's approval for one "Ask user to confirm details" request: HMAC(secret, request id), sent to that
// PC with the request over the events stream. With it the user saves their details once without the
// PIN (see lib/agent/user.ts). Nothing is stored; the request's own state makes it single-use.
export const CONFIRM_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

export function deriveApproval(secret: string, requestId: string): string {
  return createHmac("sha256", secret).update(`confirm-details:${requestId}`).digest("base64url");
}

export async function approvalFor(db: Db, requestId: string): Promise<string> {
  return deriveApproval((await loadState(db)).secret, requestId);
}

export async function approvalMatches(db: Db, requestId: string, approval: string): Promise<boolean> {
  return safeEqual(await approvalFor(db, requestId), approval);
}

// The caller's address, for rate limits and logs. With CLIENT_IP_HEADER set (the setup scripts write
// cf-connecting-ip when the Cloudflare Tunnel is on; Cloudflare sets that header itself, replacing what
// the client sent) that header is used: its first entry, or the last one for x-forwarded-for (the entry
// the proxy appended). When it is unset, or a request lacks the header (a PC on the LAN address), the
// first address in X-Forwarded-For, then X-Real-IP; "unknown" without any.
export function clientIp(req: Request): string {
  const header = process.env.CLIENT_IP_HEADER?.trim().toLowerCase();
  if (header) {
    const entries = (req.headers.get(header) ?? "").split(",").map((v) => v.trim()).filter(Boolean);
    const ip = header === "x-forwarded-for" ? entries.at(-1) : entries[0];
    if (ip) return ip.slice(0, 64);
  }
  const first = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return (first || req.headers.get("x-real-ip") || "unknown").slice(0, 64);
}

// Maps a verifyPin result to the error response every PIN-gated endpoint returns, or null on "ok".
export function pinErrorResponse(result: VerifyResult): Response | null {
  if (result === "too_many_attempts") return errorResponse(429, "too_many_attempts", "Too many wrong PINs; try again in a minute");
  if (result === "wrong_pin") return errorResponse(403, "wrong_pin", "That PIN is not the current IT PIN");
  return null;
}

export const UNLOCK_ATTEMPT_LIMIT = 20;

export async function getUnlockAttempts(db: Db, deviceId: string): Promise<SettingsUnlockAttempt[]> {
  return db
    .select()
    .from(settingsUnlockAttempts)
    .where(eq(settingsUnlockAttempts.deviceId, deviceId))
    .orderBy(desc(settingsUnlockAttempts.attemptedAt))
    .limit(UNLOCK_ATTEMPT_LIMIT);
}
