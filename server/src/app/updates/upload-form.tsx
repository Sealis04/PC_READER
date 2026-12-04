"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

// Version + setup file + current IT PIN. The file goes as the raw request body; the version and PIN go in
// headers (never in a URL).
export function UploadForm({ currentVersion, maxBytes }: { currentVersion: string | null; maxBytes: number }) {
  const router = useRouter();
  const [version, setVersion] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit() {
    if (!file) return;
    setMessage(null);
    if (file.size > maxBytes) {
      setMessage({ ok: false, text: `The file must be at most ${maxBytes / 1024 / 1024} MB` });
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/dashboard/releases", {
        method: "POST",
        headers: { "content-type": "application/octet-stream", "x-release-version": version.trim(), "x-it-pin": pin.trim() },
        body: file,
        cache: "no-store",
      });
      const body = (await res.json().catch(() => ({}))) as { message?: string; version?: string };
      if (!res.ok) throw new Error(body.message ?? `The upload was not accepted (HTTP ${res.status})`);
      setVersion("");
      setPin("");
      setFile(null);
      setMessage({ ok: true, text: `Version ${body.version} is now current. Connected Windows desktop apps are told at once; the others when they connect.` });
      router.refresh();
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : "The upload failed" });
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
          Version (wails.json productVersion)
          <input value={version} onChange={(e) => setVersion(e.target.value)} placeholder={currentVersion ? `higher than ${currentVersion}` : "0.3.0"} maxLength={32} style={{ minWidth: 160 }} />
        </label>
        <label>
          Setup file (.exe)
          <input key={file ? "set" : "empty"} type="file" accept=".exe,application/octet-stream" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <label>
          Current IT PIN
          <input value={pin} onChange={(e) => setPin(e.target.value)} inputMode="numeric" autoComplete="off" maxLength={32} style={{ minWidth: 120 }} />
        </label>
        <button type="submit" className="btn" disabled={busy || !version.trim() || !file || !pin.trim()}>
          {busy ? "Uploading…" : "Upload"}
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
