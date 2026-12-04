import type { ValidationIssue } from "@pcreader/contracts";

export const MAX_BODY_BYTES = 2 * 1024 * 1024;

export type ErrorCode =
  | "invalid_json"
  | "invalid_payload"
  | "unauthorized"
  | "invalid_enrollment_key"
  | "enrollment_disabled"
  | "wrong_pin"
  | "pin_required"
  | "approval_invalid"
  | "too_many_attempts"
  | "download_locked"
  | "payload_too_large"
  | "unsupported_media_type"
  | "not_found"
  | "conflict"
  | "secrets_unavailable";

export function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

export function errorResponse(status: number, error: ErrorCode, message: string, details?: ValidationIssue[]): Response {
  return jsonResponse(details ? { error, message, details } : { error, message }, status);
}

export class HttpError extends Error {
  constructor(public readonly response: Response) {
    super("http error");
  }
}

// Reads and parses a JSON body, enforcing the size limit (413) and JSON syntax (400).
export async function readJson(req: Request): Promise<unknown> {
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    throw new HttpError(errorResponse(415, "unsupported_media_type", "Content-Type must be application/json"));
  }
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) {
    throw new HttpError(errorResponse(413, "payload_too_large", `Body exceeds ${MAX_BODY_BYTES} bytes`));
  }
  const text = await req.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) {
    throw new HttpError(errorResponse(413, "payload_too_large", `Body exceeds ${MAX_BODY_BYTES} bytes`));
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(errorResponse(400, "invalid_json", "Body is not valid JSON"));
  }
}

// Reads a raw body of at most max bytes (413 beyond that, whether declared or not).
export async function readBytes(req: Request, max: number): Promise<Uint8Array> {
  const tooLarge = () => new HttpError(errorResponse(413, "payload_too_large", `Body exceeds ${max} bytes`));
  if (Number(req.headers.get("content-length") ?? "0") > max) throw tooLarge();
  if (!req.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

// A file download: no caching, exact length and the SHA-256 the receiver checks.
export function fileResponse(bytes: Uint8Array, filename: string, sha256: string): Response {
  return new Response(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) as Uint8Array<ArrayBuffer>, {
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(bytes.byteLength),
      "content-disposition": `attachment; filename="${filename}"`,
      "x-content-sha256": sha256,
      "cache-control": "no-store",
    },
  });
}

export function bearerToken(req: Request): string | null {
  const header = req.headers.get("authorization");
  const match = header?.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : null;
}
