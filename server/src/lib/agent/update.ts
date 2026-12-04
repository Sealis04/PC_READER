import { formatErrors, validateUpdateDownloadRequest } from "@pcreader/contracts";
import type { Db } from "@/db";
import { authenticateDevice } from "@/lib/agent/auth";
import { HttpError, errorResponse, fileResponse, readJson } from "@/lib/http";
import { pinErrorResponse, verifyPin } from "@/lib/it-pin";
import { currentRelease, releaseBytes } from "@/lib/releases";

// POST /api/agent/update/download { version, pin } — the desktop app's Install: the setup of the current
// release, after the IT PIN typed at the PC (method install_update). 404 when there is no release, 409
// when version is not the current one any more (the app was told about an older upload). The reply
// carries Content-Length and X-Content-SHA256; the app checks both before running the file.
export async function handleUpdateDownload(req: Request, db: Db): Promise<Response> {
  const device = await authenticateDevice(req, db);
  if (!device) return errorResponse(401, "unauthorized", "Missing, invalid or revoked device token");

  let body: unknown;
  try {
    body = await readJson(req);
  } catch (e) {
    if (e instanceof HttpError) return e.response;
    throw e;
  }
  if (!validateUpdateDownloadRequest(body)) {
    return errorResponse(400, "invalid_payload", "Request does not match update-download.request schema", formatErrors(validateUpdateDownloadRequest.errors));
  }

  const release = await currentRelease(db);
  if (!release) return errorResponse(404, "not_found", "No app update has been uploaded");
  if (release.version !== body.version) return errorResponse(409, "conflict", `Version ${body.version} is not the current release (${release.version})`);

  const refused = pinErrorResponse(await verifyPin(db, device.id, body.pin, "install_update"));
  if (refused) return refused;

  const bytes = await releaseBytes(db, release.id);
  if (!bytes) return errorResponse(404, "not_found", "The release file is missing");
  return fileResponse(bytes, release.filename, release.sha256);
}
