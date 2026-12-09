import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { validateAddressProofResponse, type RegisterResponse } from "@pcreader/contracts";
import { eq } from "drizzle-orm";
import { closeDb, getDb } from "@/db";
import { devices } from "@/db/schema";
import { addressProof, handleAddressProof, PROOF_MAX_PER_WINDOW, resetAddressProofLimit } from "@/lib/agent/address-proof";
import { handleRegister } from "@/lib/agent/register";
import { hashToken } from "@/lib/tokens";
import { jsonRequest, loadFixture, prepareDatabase, registerFixture, resetDatabase } from "./helpers";

beforeAll(prepareDatabase);
beforeEach(async () => {
  await resetDatabase();
  resetAddressProofLimit();
});
afterAll(closeDb);

const db = () => getDb();
const nonce = "ab".repeat(32);
const ask = (body: unknown, ip = "10.0.0.7", now?: number) =>
  handleAddressProof(jsonRequest("/api/agent/address-proof", body, { "x-forwarded-for": ip }), db(), now);

async function registerDevice(): Promise<{ token: string; deviceId: string }> {
  const res = await handleRegister(jsonRequest("/api/agent/register", registerFixture("windows-desktop")), db());
  const b = (await res.json()) as RegisterResponse;
  return { token: b.device_token, deviceId: b.device_id };
}

describe("POST /api/agent/address-proof", () => {
  test("the fixture proof is the HMAC of the sample token's hash", () => {
    const req = loadFixture<{ device_id: string; nonce: string }>("address-proof/request.json");
    const res = loadFixture<{ proof: string }>("address-proof/response.json");
    expect(addressProof(hashToken("pcr_SAMPLE-token-for-address-proof"), req.device_id, req.nonce)).toBe(res.proof);
  });

  test("a registered device gets a proof the PC can check from its own token", async () => {
    const { token, deviceId } = await registerDevice();
    const res = await ask({ device_id: deviceId, nonce });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(validateAddressProofResponse(body)).toBe(true);
    expect(body.proof).toBe(addressProof(hashToken(token), deviceId, nonce));
    // Bound to the nonce: another nonce, another proof.
    const other = await (await ask({ device_id: deviceId, nonce: "cd".repeat(32) })).json();
    expect(other.proof).not.toBe(body.proof);
  });

  test("404 for an unknown or deregistered device; 400 for a bad body", async () => {
    expect((await ask({ device_id: crypto.randomUUID(), nonce })).status).toBe(404);
    const { deviceId } = await registerDevice();
    await db().update(devices).set({ tokenHash: null }).where(eq(devices.id, deviceId));
    expect((await ask({ device_id: deviceId, nonce })).status).toBe(404);
    expect((await ask({ device_id: deviceId, nonce: "short" })).status).toBe(400);
    expect((await ask({ device_id: deviceId, nonce, token: "pcr_x" })).status).toBe(400);
  });

  test("rate-limited per client IP", async () => {
    const t = Date.now();
    for (let i = 0; i < PROOF_MAX_PER_WINDOW; i++) expect((await ask({ device_id: crypto.randomUUID(), nonce }, "10.0.0.5", t)).status).toBe(404);
    expect((await ask({ device_id: crypto.randomUUID(), nonce }, "10.0.0.5", t)).status).toBe(429);
    expect((await ask({ device_id: crypto.randomUUID(), nonce }, "10.0.0.6", t)).status).toBe(404);
    expect((await ask({ device_id: crypto.randomUUID(), nonce }, "10.0.0.5", t + 61_000)).status).toBe(404);
  });
});
