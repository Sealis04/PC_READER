import type { Db } from "@/db";
import { redeemDownloadPin, redeemDownloadToken } from "@/lib/download-pin";
import { HttpError, errorResponse, fileResponse, jsonResponse, readJson } from "@/lib/http";
import { clientIp } from "@/lib/it-pin";
import { releaseBytes } from "@/lib/releases";

// The public installer download (M8), behind the download PIN. Reachable without Cloudflare Access
// (bypass paths /download and /api/download*).

// POST /api/download { pin } → 200 { url, version, size, sha256, filename, expires_at }; 403 wrong_pin,
// 429 too_many_attempts (this client) or download_locked (everyone, see downloadLockedUntil), 404 not_found (no installer uploaded yet). url carries the 10-minute token.
export async function handleDownloadPin(req: Request, db: Db): Promise<Response> {
  let json: unknown;
  try {
    json = await readJson(req);
  } catch (e) {
    if (e instanceof HttpError) return e.response;
    throw e;
  }
  const out = await redeemDownloadPin(db, (json as { pin?: unknown } | null)?.pin, clientIp(req));
  if (!out.ok) {
    if (out.reason === "no_release") return errorResponse(404, "not_found", "No installer has been uploaded yet");
    if (out.reason === "download_locked") {
      const minutes = Math.max(1, Math.ceil((out.lockedUntil.getTime() - Date.now()) / 60_000));
      const message = `The download page is locked for ${minutes} min after too many wrong PINs`;
      return jsonResponse({ error: "download_locked", message, locked_until: out.lockedUntil.toISOString() }, 429);
    }
    if (out.reason === "too_many_attempts") return errorResponse(429, "too_many_attempts", "Too many wrong PINs; try again in a minute");
    return errorResponse(403, "wrong_pin", "That is not the current download PIN");
  }
  const r = out.release;
  return jsonResponse({
    url: `/api/download/file?token=${encodeURIComponent(out.token)}`,
    version: r.version,
    size: r.size,
    sha256: r.sha256,
    filename: r.filename,
    expires_at: out.expiresAt.toISOString(),
  });
}

// GET /api/download/file?token=… — the setup file. A bad, expired or outdated token sends the browser
// back to /download with the reason, where the page asks for the PIN again.
export async function handleDownloadFile(req: Request, db: Db): Promise<Response> {
  const url = new URL(req.url);
  const out = await redeemDownloadToken(db, url.searchParams.get("token"), clientIp(req));
  if (!out.ok) {
    return new Response(null, { status: 303, headers: { location: `/download?error=${out.reason}`, "cache-control": "no-store" } });
  }
  const bytes = await releaseBytes(db, out.release.id);
  if (!bytes) return errorResponse(404, "not_found", "The installer file is missing");
  return fileResponse(bytes, out.release.filename, out.release.sha256);
}
