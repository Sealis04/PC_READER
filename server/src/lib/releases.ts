import { createHash } from "node:crypto";
import { and, eq, isNotNull } from "drizzle-orm";
import type { Db } from "@/db";
import { appReleaseFiles, appReleases, devices, type AppRelease } from "@/db/schema";
import { verifyPin, type VerifyResult } from "@/lib/it-pin";
import { broadcast } from "@/lib/notifier";

// Desktop app releases (M8): the only code that reads or writes app_releases / app_release_files.
// IT uploads the Windows setup on /updates (IT PIN); the highest version is current; releases are never
// deleted or edited. Desktop apps on Windows that run an older version are told over their stream.

export const MAX_RELEASE_BYTES = 64 * 1024 * 1024;

export type Semver = [number, number, number];

// Strict MAJOR.MINOR.PATCH (no leading zeros), the form wails.json productVersion and uploads use.
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

// Parses a version a PC reports. "+…" is build metadata and is ignored ("0.2.0+abc1234" is 0.2.0);
// anything else that is not plain MAJOR.MINOR.PATCH (a pre-release, "0.1.0-dev", junk) gives null.
export function parseSemver(raw: string | null | undefined): Semver | null {
  if (!raw) return null;
  const m = SEMVER_RE.exec(raw.trim().split("+")[0]);
  if (!m) return null;
  const v = [Number(m[1]), Number(m[2]), Number(m[3])] as Semver;
  return v.every(Number.isSafeInteger) ? v : null;
}

export function compareSemver(a: Semver, b: Semver): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

// Whether a PC's reported version is older than current. Unknown or unparseable counts as behind.
export function isVersionBehind(agentVersion: string | null | undefined, current: string): boolean {
  const cur = parseSemver(current);
  if (!cur) return false;
  const v = parseSemver(agentVersion);
  return v === null || compareSemver(v, cur) < 0;
}

// The PCs that can install a desktop update in the app: the desktop app (client=desktop) on Windows.
export interface UpdateCandidate {
  agentVersion: string | null;
  agentClient: string | null;
  agentOs: string | null;
}

export function isBehind(device: UpdateCandidate, current: Pick<AppRelease, "version"> | null): boolean {
  return Boolean(current) && device.agentClient === "desktop" && device.agentOs === "windows" && isVersionBehind(device.agentVersion, current!.version);
}

export const releaseFilename = (version: string) => `PC_READER-setup-${version}.exe`;

export class ReleaseError extends Error {
  constructor(
    public readonly status: 400 | 403 | 409 | 413 | 429,
    public readonly code: "invalid_payload" | "wrong_pin" | "too_many_attempts" | "conflict" | "payload_too_large",
    message: string,
  ) {
    super(message);
  }
}

function refused(result: Exclude<VerifyResult, "ok">): ReleaseError {
  return result === "too_many_attempts"
    ? new ReleaseError(429, "too_many_attempts", "Too many wrong PINs; try again in a minute")
    : new ReleaseError(403, "wrong_pin", "That PIN is not the current IT PIN");
}

// Every release, newest version first (metadata only; the bytes stay in app_release_files).
export async function listReleases(db: Db): Promise<AppRelease[]> {
  const rows = await db.select().from(appReleases);
  return rows.sort((a, b) => compareSemver(parseSemver(b.version)!, parseSemver(a.version)!));
}

export async function currentRelease(db: Db): Promise<AppRelease | null> {
  return (await listReleases(db))[0] ?? null;
}

export async function getRelease(db: Db, id: string): Promise<AppRelease | null> {
  const [row] = await db.select().from(appReleases).where(eq(appReleases.id, id));
  return row ?? null;
}

export async function releaseBytes(db: Db, releaseId: string): Promise<Buffer | null> {
  const [row] = await db.select({ bytes: appReleaseFiles.bytes }).from(appReleaseFiles).where(eq(appReleaseFiles.releaseId, releaseId));
  return row?.bytes ?? null;
}

// Checks an upload before the PIN is: a valid version higher than the current one and a Windows
// executable (MZ header) of 1 byte to 64 MB.
export function validateUpload(version: unknown, bytes: Uint8Array, current: Pick<AppRelease, "version"> | null): string {
  const v = typeof version === "string" ? version.trim() : "";
  if (!SEMVER_RE.test(v)) throw new ReleaseError(400, "invalid_payload", "The version must look like 0.3.0 (wails.json productVersion)");
  if (current && compareSemver(parseSemver(v)!, parseSemver(current.version)!) <= 0) {
    throw new ReleaseError(409, "conflict", `The version must be higher than the current ${current.version}`);
  }
  if (bytes.length > MAX_RELEASE_BYTES) throw new ReleaseError(413, "payload_too_large", `The file must be at most ${MAX_RELEASE_BYTES / 1024 / 1024} MB`);
  if (bytes.length < 2 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) throw new ReleaseError(400, "invalid_payload", "That is not a Windows program (.exe); upload PC_READER-setup.exe");
  return v;
}

export const sha256Hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

// IT's upload (needs the IT PIN): stores the release and tells every open desktop app stream.
export async function uploadRelease(db: Db, input: { version: unknown; bytes: Uint8Array; pin: unknown; clientIp: string }, now = new Date()): Promise<AppRelease> {
  const version = validateUpload(input.version, input.bytes, await currentRelease(db));
  const result = await verifyPin(db, { deviceId: null, clientIp: input.clientIp }, typeof input.pin === "string" ? input.pin.trim() : "", "upload_release", now);
  if (result !== "ok") throw refused(result);
  const row = await db.transaction(async (tx) => {
    const [r] = await tx
      .insert(appReleases)
      .values({ version, platform: "windows", size: input.bytes.length, sha256: sha256Hex(input.bytes), filename: releaseFilename(version), clientIp: input.clientIp, createdAt: now })
      .onConflictDoNothing({ target: appReleases.version })
      .returning();
    if (!r) throw new ReleaseError(409, "conflict", `Version ${version} was already uploaded`);
    await tx.insert(appReleaseFiles).values({ releaseId: r.id, bytes: Buffer.from(input.bytes) });
    return r;
  });
  broadcast("update");
  return row;
}

export interface VersionCount {
  version: string;
  count: number;
  outOfDate: boolean;
}

export interface VersionSummary {
  // Registered Windows PCs per reported version (null shown as "unknown"), newest first.
  versions: VersionCount[];
  outOfDate: number;
}

// The /updates "devices by version" table: registered Windows PCs grouped by agent version. Out of date
// = older than the current release (or unknown); with no release yet nothing is out of date.
export async function versionSummary(db: Db, current: Pick<AppRelease, "version"> | null): Promise<VersionSummary> {
  const rows = await db
    .select({ agentVersion: devices.agentVersion })
    .from(devices)
    .where(and(isNotNull(devices.tokenHash), eq(devices.osType, "windows")));
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.agentVersion ?? "unknown", (counts.get(r.agentVersion ?? "unknown") ?? 0) + 1);
  const versions = [...counts].map(([version, count]) => ({
    version,
    count,
    outOfDate: current !== null && isVersionBehind(version === "unknown" ? null : version, current.version),
  }));
  versions.sort((a, b) => {
    const x = parseSemver(a.version);
    const y = parseSemver(b.version);
    if (x && y) return compareSemver(y, x) || a.version.localeCompare(b.version);
    return x ? -1 : y ? 1 : a.version.localeCompare(b.version);
  });
  return { versions, outOfDate: versions.filter((v) => v.outOfDate).reduce((n, v) => n + v.count, 0) };
}
