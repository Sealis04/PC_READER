import { createHmac, timingSafeEqual } from "node:crypto";
import { TIME_ZONE } from "@/lib/format";

// Shared by the IT PIN (lib/it-pin.ts, 1-hour step) and the download PIN (lib/download-pin.ts, 1, 8 or
// 24 hours): a short code from HMAC(secret, "<step key>:<generation>"), like TOTP. Steps follow the
// wall clock in DISPLAY_TIMEZONE, so an 8-hour PIN changes at 00:00, 08:00 and 16:00 local time and a
// 24-hour one at midnight.

const parts = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

function localParts(now: Date): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of parts.formatToParts(now)) if (p.type !== "literal") out[p.type] = Number(p.value);
  return out;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

// "2026-10-20T15" for a 1-hour step; "2026-10-20T08" for every time from 08:00 to 15:59 with an 8-hour step.
export function stepKey(now: Date, stepHours = 1): string {
  const p = localParts(now);
  const hour = p.hour - (p.hour % stepHours);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}T${pad(hour)}`;
}

// The end of the current step in the display time zone (counts the minutes left, so the :30/:45 zones
// work too).
export function stepEndsAt(now: Date, stepHours = 1): Date {
  const p = localParts(now);
  const hoursLeft = stepHours - 1 - (p.hour % stepHours);
  const ms = ((hoursLeft * 60 + 59 - p.minute) * 60 + (60 - p.second)) * 1000 - now.getMilliseconds();
  return new Date(now.getTime() + ms);
}

// RFC 4226 dynamic truncation of HMAC-SHA256(secret, message) to `digits` decimal digits.
export function truncatedCode(secret: string, message: string, digits: number): string {
  const mac = createHmac("sha256", secret).update(message).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  const code = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(code % 10 ** digits).padStart(digits, "0");
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
