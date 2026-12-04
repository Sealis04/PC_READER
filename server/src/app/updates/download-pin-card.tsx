"use client";

import { useEffect, useState } from "react";

interface State {
  pin: string;
  expiresAt: string;
  stepHours: number;
}

const STEPS = [1, 8, 24];

function remaining(expiresAt: string, now: number): string {
  const s = Math.max(0, Math.round((new Date(expiresAt).getTime() - now) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h} h ${m} min` : `${m}:${String(s % 60).padStart(2, "0")}`;
}

// The current download PIN with a live countdown, the step (1, 8 or 24 hours) and "New PIN now".
export function DownloadPinCard({ initial, timeZone }: { initial: State; timeZone: string }) {
  const [state, setState] = useState<State>(initial);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function call(init?: RequestInit) {
    setError(null);
    try {
      const res = await fetch("/api/dashboard/download-pin", { ...init, cache: "no-store" });
      if (!res.ok) throw new Error(`The server answered HTTP ${res.status}`);
      const b = (await res.json()) as { pin: string; expires_at: string; step_hours: number };
      setState({ pin: b.pin, expiresAt: b.expires_at, stepHours: b.step_hours });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not reach the server");
    }
  }

  const expired = new Date(state.expiresAt).getTime() <= now;
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (expired) void call();
  }, [expired]);

  const changesAt = new Intl.DateTimeFormat("en-PH", { timeZone, weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(state.expiresAt));

  return (
    <div className="edit">
      <p className="mono" style={{ fontSize: 36, letterSpacing: "0.15em", margin: "4px 0" }} aria-label="Current download PIN">
        {state.pin}
      </p>
      <p className="sub">
        Changes {changesAt} (in <span className="num">{remaining(state.expiresAt, now)}</span>)
      </p>
      <div className="row">
        <label>
          Changes every
          <select
            value={state.stepHours}
            disabled={busy}
            style={{ minWidth: 120 }}
            onChange={async (e) => {
              setBusy(true);
              await call({ method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ step_hours: Number(e.target.value) }) });
              setBusy(false);
            }}
          >
            {STEPS.map((h) => (
              <option key={h} value={h}>
                {h} {h === 1 ? "hour" : "hours"}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="btn"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await call({ method: "POST" });
            setBusy(false);
          }}
        >
          New PIN now
        </button>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </div>
  );
}
