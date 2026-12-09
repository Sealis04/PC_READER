import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { type RegisterResponse, type UserDetails } from "@pcreader/contracts";
import { asc, eq } from "drizzle-orm";
import { closeDb, getDb } from "@/db";
import { deviceFieldHistory, devices } from "@/db/schema";
import { handleRegister, LOCATION_FROM_SIGNUP } from "@/lib/agent/register";
import { handleMe } from "@/lib/agent/server-move";
import { handleUserUpdate, LOCATION_FROM_PC } from "@/lib/agent/user";
import { setLocation } from "@/lib/inventory";
import { auth, jsonRequest, loadFixture, prepareDatabase, registerFixture, resetDatabase, testPin } from "./helpers";

beforeAll(prepareDatabase);
beforeEach(resetDatabase);
afterAll(closeDb);

const db = () => getDb();

async function register(location?: string): Promise<{ token: string; deviceId: string }> {
  const body = registerFixture("windows-desktop");
  const res = await handleRegister(jsonRequest("/api/agent/register", location === undefined ? body : { ...body, location }), db());
  expect(res.status).toBe(201);
  const b = (await res.json()) as RegisterResponse;
  return { token: b.device_token, deviceId: b.device_id };
}

function putUser(token: string, extra: Record<string, unknown>) {
  const user = loadFixture<UserDetails>("user/windows-desktop.json");
  const req = jsonRequest("/api/agent/user", { ...user, it_pin: testPin(), ...extra }, auth(token));
  return handleUserUpdate(new Request(req, { method: "PUT" }), db());
}

const locationOf = async (id: string) => (await db().select({ l: devices.location }).from(devices).where(eq(devices.id, id)))[0].l;
const history = (id: string) => db().select().from(deviceFieldHistory).where(eq(deviceFieldHistory.deviceId, id)).orderBy(asc(deviceFieldHistory.changedAt));
const me = async (token: string) => (await handleMe(new Request("http://localhost/api/agent/me", { headers: auth(token) }), db())).json();

describe("location from the PC", () => {
  test("sign-up sets it (trimmed) with a history row", async () => {
    const { token, deviceId } = await register("  Admin office, 2nd floor ");
    expect(await locationOf(deviceId)).toBe("Admin office, 2nd floor");
    const h = await history(deviceId);
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ field: "location", oldValue: null, newValue: "Admin office, 2nd floor", reason: LOCATION_FROM_SIGNUP });
    expect(await me(token)).toMatchObject({ device_id: deviceId, location: "Admin office, 2nd floor" });
  });

  test("an older app without a location registers and leaves IT's location alone", async () => {
    const { deviceId } = await register("Room 1");
    await setLocation(db(), deviceId, "Room 9 (set by IT)");
    await register();
    expect(await locationOf(deviceId)).toBe("Room 9 (set by IT)");
  });

  test("Update my details changes it only when sent, and returns the current one", async () => {
    const { token, deviceId } = await register("Room 1");
    await setLocation(db(), deviceId, "Room 2 (set by IT)");
    let res = await putUser(token, {});
    expect(res.status).toBe(200);
    expect((await res.json()).location).toBe("Room 2 (set by IT)");
    expect(await locationOf(deviceId)).toBe("Room 2 (set by IT)");

    res = await putUser(token, { location: "Room 3" });
    expect((await res.json()).location).toBe("Room 3");
    const rows = await history(deviceId);
    expect(rows.find((r) => r.newValue === "Room 3")).toMatchObject({ oldValue: "Room 2 (set by IT)", newValue: "Room 3", reason: LOCATION_FROM_PC });
  });

  test("blank or too long is refused before anything changes", async () => {
    const { token, deviceId } = await register("Room 1");
    for (const bad of ["   ", "x".repeat(201)]) expect((await putUser(token, { location: bad })).status).toBe(400);
    expect(await locationOf(deviceId)).toBe("Room 1");
  });

  test("a wrong PIN changes nothing", async () => {
    const { token, deviceId } = await register("Room 1");
    expect((await putUser(token, { location: "Room 5", it_pin: "000000" })).status).toBe(403);
    expect(await locationOf(deviceId)).toBe("Room 1");
  });
});
