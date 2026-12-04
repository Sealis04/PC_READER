import type { Db } from "@/db";
import type { AppRelease } from "@/db/schema";
import { currentDownloadPin, isStepHours, rotateDownloadPin, setDownloadPinStep, type CurrentDownloadPin } from "@/lib/download-pin";
import { HttpError, errorResponse, jsonResponse, readBytes, readJson } from "@/lib/http";
import { clientIp } from "@/lib/it-pin";
import { listReleases, MAX_RELEASE_BYTES, ReleaseError, uploadRelease } from "@/lib/releases";

const releaseBody = (r: AppRelease) => ({
  id: r.id,
  version: r.version,
  platform: r.platform,
  size: r.size,
  sha256: r.sha256,
  filename: r.filename,
  created_at: r.createdAt.toISOString(),
});

// GET /api/dashboard/releases — every release, newest first (no bytes).
export async function handleListReleases(db: Db): Promise<Response> {
  return jsonResponse((await listReleases(db)).map(releaseBody));
}

// POST /api/dashboard/releases — the setup file as the raw body (at most 64 MB), the version in
// X-Release-Version and the IT PIN in X-IT-PIN (headers, so the PIN is never in a URL). 201 with the
// release; 400 bad version or not an .exe, 409 not higher than current, 413 too large, 403/429 PIN.
export async function handleUploadRelease(req: Request, db: Db): Promise<Response> {
  let bytes: Uint8Array;
  try {
    bytes = await readBytes(req, MAX_RELEASE_BYTES);
  } catch (e) {
    if (e instanceof HttpError) return errorResponse(413, "payload_too_large", `The file must be at most ${MAX_RELEASE_BYTES / 1024 / 1024} MB`);
    throw e;
  }
  try {
    const r = await uploadRelease(db, { version: req.headers.get("x-release-version"), bytes, pin: req.headers.get("x-it-pin"), clientIp: clientIp(req) });
    return jsonResponse(releaseBody(r), 201);
  } catch (e) {
    if (e instanceof ReleaseError) return errorResponse(e.status, e.code, e.message);
    throw e;
  }
}

const pinBody = (c: CurrentDownloadPin) => ({ pin: c.pin, expires_at: c.expiresAt.toISOString(), step_hours: c.stepHours });

// GET /api/dashboard/download-pin — the current download PIN, when it changes and the step.
export async function handleGetDownloadPin(db: Db): Promise<Response> {
  return jsonResponse(pinBody(await currentDownloadPin(db)));
}

// POST /api/dashboard/download-pin — "New PIN now". No staff login yet (accepted risk).
export async function handleRotateDownloadPin(db: Db): Promise<Response> {
  return jsonResponse(pinBody(await rotateDownloadPin(db)));
}

// PUT /api/dashboard/download-pin { step_hours: 1 | 8 | 24 } — how often the PIN changes.
export async function handleSetDownloadPinStep(req: Request, db: Db): Promise<Response> {
  let json: unknown;
  try {
    json = await readJson(req);
  } catch (e) {
    if (e instanceof HttpError) return e.response;
    throw e;
  }
  const step = (json as { step_hours?: unknown } | null)?.step_hours;
  if (!isStepHours(step)) return errorResponse(400, "invalid_payload", "step_hours must be 1, 8 or 24");
  return jsonResponse(pinBody(await setDownloadPinStep(db, step)));
}
