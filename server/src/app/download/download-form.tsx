"use client";

import { useState } from "react";

// The download PIN goes in a POST body; the reply is a 10-minute link, which the browser then opens.
export function DownloadForm({ initialError }: { initialError: string | null }) {
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(initialError ? { ok: false, text: initialError } : null);

  async function submit() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/download", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pin: pin.trim() }),
        cache: "no-store",
      });
      const body = (await res.json().catch(() => ({}))) as { url?: string; message?: string; filename?: string };
      if (!res.ok || !body.url) throw new Error(body.message ?? `The download was refused (HTTP ${res.status})`);
      setPin("");
      setMessage({ ok: true, text: `Downloading ${body.filename}. Run it and approve the Windows prompt.` });
      window.location.assign(body.url);
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : "The download failed" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="edit"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="row">
        <label>
          Download PIN
          <input value={pin} onChange={(e) => setPin(e.target.value)} inputMode="numeric" autoComplete="off" maxLength={6} style={{ minWidth: 140 }} autoFocus />
        </label>
        <button type="submit" className="btn" disabled={busy || pin.trim().length !== 6}>
          Download
        </button>
      </div>
      {message && (
        <p role={message.ok ? "status" : "alert"} className={message.ok ? "sub" : "error"}>
          {message.text}
        </p>
      )}
    </form>
  );
}
