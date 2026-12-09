import { createHmac } from "node:crypto";
import { ADDRESS_PROOF_LABEL, formatErrors, validateAddressProofRequest, type AddressProofResponse } from "@pcreader/contracts";
import { and, eq, isNotNull } from "drizzle-orm";
import type { Db } from "@/db";
import { devices } from "@/db/schema";
import { HttpError, errorResponse, jsonResponse, readJson } from "@/lib/http";
import { clientIp } from "@/lib/it-pin";

// Offline address change: a PC that cannot reach its server asks a new address to prove that it
// registered this PC before the PC sends its token there. The proof is an HMAC keyed with the stored
// token hash, which only this server (and the PC, from its own token) can compute. No token is sent,
// and the nonce and proof are never logged.

export const PROOF_MAX_PER_WINDOW = 30;
export const PROOF_WINDOW_MS = 60_000;

// Per client IP, in memory: the server assumes one instance, and a proof gives away nothing to guess
// at, so the limit only keeps the endpoint from being hammered.
const calls = new Map<string, number[]>();

export function resetAddressProofLimit(): void {
  calls.clear();
}

function overLimit(ip: string, now: number): boolean {
  const recent = (calls.get(ip) ?? []).filter((t) => now - t < PROOF_WINDOW_MS);
  if (recent.length >= PROOF_MAX_PER_WINDOW) {
    calls.set(ip, recent);
    return true;
  }
  recent.push(now);
  calls.set(ip, recent);
  if (calls.size > 10_000) {
    for (const [k, v] of calls) if (!v.some((t) => now - t < PROOF_WINDOW_MS)) calls.delete(k);
  }
  return false;
}

// The proof for a device's stored token hash (see address-proof.response).
export function addressProof(tokenHash: string, deviceId: string, nonce: string): string {
  return createHmac("sha256", Buffer.from(tokenHash, "utf8")).update(`${ADDRESS_PROOF_LABEL}\n${deviceId}\n${nonce}`).digest("hex");
}

// POST /api/agent/address-proof { device_id, nonce } → { proof }. Public (no token). 404 when no
// registered device has that id, 429 past the per-IP limit.
export async function handleAddressProof(req: Request, db: Db, now = Date.now()): Promise<Response> {
  if (overLimit(clientIp(req), now)) return errorResponse(429, "too_many_attempts", "Too many requests; try again in a minute");
  let body: unknown;
  try {
    body = await readJson(req);
  } catch (e) {
    if (e instanceof HttpError) return e.response;
    throw e;
  }
  if (!validateAddressProofRequest(body)) {
    return errorResponse(400, "invalid_payload", "Request does not match address-proof.request schema", formatErrors(validateAddressProofRequest.errors));
  }
  const [device] = await db
    .select({ id: devices.id, tokenHash: devices.tokenHash })
    .from(devices)
    .where(and(eq(devices.id, body.device_id), isNotNull(devices.tokenHash)))
    .limit(1);
  if (!device?.tokenHash) return errorResponse(404, "not_found", "This server does not know that computer");
  const response: AddressProofResponse = { proof: addressProof(device.tokenHash, device.id, body.nonce) };
  return jsonResponse(response);
}
