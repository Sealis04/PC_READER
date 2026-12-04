import { formatErrors, validateEventsRequest, type EventsMessage } from "@pcreader/contracts";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db";
import { deviceRequests, devices } from "@/db/schema";
import { authenticateDevice } from "@/lib/agent/auth";
import { errorResponse } from "@/lib/http";
import { approvalFor } from "@/lib/it-pin";
import { registerConnection, subscribe, subscribeBroadcast, type BroadcastKind } from "@/lib/notifier";
import { pcHashForCurrent } from "@/lib/recovery-key";
import { currentRelease, isBehind } from "@/lib/releases";
import { moveForDevice } from "@/lib/server-move";
import { expireStalePrompts } from "@/lib/requests";

export const HEARTBEAT_SECONDS = 25;

const encoder = new TextEncoder();

function frame(message: EventsMessage): Uint8Array {
  return encoder.encode(`event: ${message.event}\ndata: ${JSON.stringify(message.data)}\n\n`);
}

// Clears the online flag left behind by a previous server process (streams do not survive a restart).
export async function resetOnlineFlags(db: Db): Promise<void> {
  await db.update(devices).set({ online: false, connectionId: null }).where(eq(devices.online, true));
}

// GET /api/agent/events — the device's long-lived Server-Sent Events stream. Open means Online.
// On open every pending request is sent (and delivered ones again, in case the agent died before
// finishing), then new requests the moment they are queued. A heartbeat comment keeps proxies
// from closing an idle stream.
export async function handleEvents(req: Request, db: Db): Promise<Response> {
  const device = await authenticateDevice(req, db);
  if (!device) return errorResponse(401, "unauthorized", "Missing, invalid or revoked device token");

  // The hello: agent_version always; client and os only from the desktop app (M8). Absent keys stay absent.
  const params = new URL(req.url).searchParams;
  const query = Object.fromEntries(
    (["agent_version", "client", "os"] as const).flatMap((k) => (params.has(k) ? [[k, params.get(k)!]] : [])),
  ) as { agent_version?: string; client?: string; os?: string };
  if (!validateEventsRequest(query)) {
    return errorResponse(400, "invalid_payload", "Query does not match events.request schema", formatErrors(validateEventsRequest.errors));
  }

  // What this stream's app is, for update_available.
  const hello = { agentVersion: query.agent_version ?? null, agentClient: query.client ?? null, agentOs: query.os ?? null };
  const connectionId = crypto.randomUUID();
  let cleanup: () => Promise<void> = async () => {};

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const timers: { heartbeat?: ReturnType<typeof setInterval> } = {};
      let unsubscribe = () => {};
      let forget = () => {};
      let unsubscribeAll = () => {};
      let chain: Promise<void> = Promise.resolve();

      const send = (chunk: Uint8Array) => {
        if (!closed) controller.enqueue(chunk);
      };

      cleanup = async () => {
        if (closed) return;
        closed = true;
        clearInterval(timers.heartbeat);
        unsubscribe();
        unsubscribeAll();
        forget();
        try {
          controller.close();
        } catch {
          // already closed by the client
        }
        const now = new Date();
        // Only the stream that is still the device's current one flips it offline.
        await db
          .update(devices)
          .set({ online: false, connectionId: null, lastSeenAt: now })
          .where(and(eq(devices.id, device.id), eq(devices.connectionId, connectionId)));
      };

      // Sends the requests the agent has not been given yet (and, on connect, delivered ones again).
      const flush = (includeDelivered: boolean) => {
        chain = chain.then(async () => {
          if (closed) return;
          await expireStalePrompts(db, device.id);
          const statuses = includeDelivered ? (["pending", "delivered"] as const) : (["pending"] as const);
          const rows = await db
            .select()
            .from(deviceRequests)
            .where(and(eq(deviceRequests.deviceId, device.id), inArray(deviceRequests.status, [...statuses])))
            .orderBy(asc(deviceRequests.createdAt));
          // Mark delivered first: a request sent but still "pending" would be sent again by the
          // next notification, while one marked but lost is re-sent on reconnect.
          const pendingIds = rows.filter((r) => r.status === "pending").map((r) => r.id);
          if (pendingIds.length > 0) {
            await db
              .update(deviceRequests)
              .set({ status: "delivered", deliveredAt: new Date() })
              .where(and(inArray(deviceRequests.id, pendingIds), eq(deviceRequests.status, "pending")));
          }
          for (const r of rows) {
            const data = { id: r.id, type: r.type, created_at: r.createdAt.toISOString() };
            // "Confirm details" carries IT's one-time approval, so the user can save without the PIN.
            const approval = r.type === "prompt_details_update" ? { approval: await approvalFor(db, r.id) } : {};
            send(frame({ event: "request", data: { ...data, ...approval } }));
          }
        }).catch(() => {
          // a failed read is retried by the next notification or reconnect
        });
        return chain;
      };

      // Server-wide news: the current recovery key's hash (on connect only when this PC has not
      // acknowledged it; on rotation always), the active server move until this PC reports it moved, and
      // the current desktop release when this stream's app is behind it.
      const announce = (kind: BroadcastKind, onConnect: boolean) => {
        chain = chain.then(async () => {
          if (closed) return;
          if (kind === "recovery_key") {
            const current = await pcHashForCurrent(db);
            if (current && (!onConnect || device.recoveryKeyVersion !== current.version)) {
              send(frame({ event: "recovery_key", data: current }));
            }
          }
          if (kind === "server_move") {
            const move = await moveForDevice(db, device.id);
            if (move) send(frame({ event: "server_moved", data: { move_id: move.id, url: move.url } }));
          }
          // M8: a Windows desktop app older than the current release (on connect and on upload).
          if (kind === "update") {
            const release = await currentRelease(db);
            if (release && isBehind(hello, release)) {
              send(frame({ event: "update_available", data: { version: release.version, size: release.size, sha256: release.sha256 } }));
            }
          }
        }).catch(() => {
          // sent again on the next reconnect
        });
        return chain;
      };

      // Subscribe before reading so a request queued meanwhile is not missed.
      unsubscribe = subscribe(device.id, () => void flush(false));
      unsubscribeAll = subscribeBroadcast((kind) => void announce(kind, false));
      forget = registerConnection(device.id, { id: connectionId, close: () => void cleanup() });
      const now = new Date();
      await db
        .update(devices)
        .set({
          online: true,
          connectionId,
          connectedAt: now,
          lastSeenAt: now,
          ...hello,
        })
        .where(eq(devices.id, device.id));
      send(frame({ event: "hello", data: { heartbeat_seconds: HEARTBEAT_SECONDS } }));
      await flush(true);
      await announce("recovery_key", true);
      await announce("server_move", true);
      await announce("update", true);
      timers.heartbeat = setInterval(() => send(encoder.encode(": heartbeat\n\n")), HEARTBEAT_SECONDS * 1000);
      req.signal.addEventListener("abort", () => void cleanup());
      if (req.signal.aborted) await cleanup();
    },
    cancel() {
      return cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
