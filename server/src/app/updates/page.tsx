import Link from "next/link";
import { getDb } from "@/db";
import { currentDownloadPin, downloadLockedUntil } from "@/lib/download-pin";
import { formatBytes, formatDateTime, TIME_ZONE } from "@/lib/format";
import { listReleases, MAX_RELEASE_BYTES, versionSummary } from "@/lib/releases";
import { DownloadPinCard } from "./download-pin-card";
import { UploadForm } from "./upload-form";

export const dynamic = "force-dynamic";

export const metadata = { title: "App updates" };

export default async function UpdatesPage() {
  const db = getDb();
  const releases = await listReleases(db);
  const current = releases[0] ?? null;
  const [summary, pin, lockedUntil] = await Promise.all([versionSummary(db, current), currentDownloadPin(db), downloadLockedUntil(db)]);
  const lockedMinutes = lockedUntil ? Math.max(1, Math.ceil((lockedUntil.getTime() - Date.now()) / 60_000)) : 0;

  return (
    <>
      <div>
        <h1>App updates</h1>
        <p className="sub">
          Upload a new Windows setup (<span className="mono">PC_READER-setup.exe</span>). Windows desktop apps that are behind show &quot;Update available&quot; and install it when someone at the PC presses Install and types the IT PIN; IT approves the Windows admin prompt. macOS updates are not handled here yet.
        </p>
      </div>

      <div className="grid">
        <section className="panel pad">
          <h2>Current release</h2>
          {current ? (
            <dl>
              <dt>Version</dt>
              <dd className="mono">{current.version}</dd>
              <dt>File</dt>
              <dd className="mono">{current.filename}</dd>
              <dt>Size</dt>
              <dd>{formatBytes(current.size)}</dd>
              <dt>SHA-256</dt>
              <dd className="mono">{current.sha256}</dd>
              <dt>Uploaded</dt>
              <dd>{formatDateTime(current.createdAt)}</dd>
            </dl>
          ) : (
            <p className="sub">No release uploaded yet. PCs on 0.2.x need 0.3.0 installed by hand once; after that, updates come through here.</p>
          )}
        </section>

        <section className="panel pad">
          <h2>Upload a new version</h2>
          <UploadForm currentVersion={current?.version ?? null} maxBytes={MAX_RELEASE_BYTES} />
        </section>

        <section className="panel pad">
          <h2>Download PIN</h2>
          <p className="sub">
            Anyone with this PIN can get the current installer from <Link href="/download">/download</Link> (for setting up a new PC). It is not the IT PIN and cannot register a PC by itself.
          </p>
          {lockedUntil && (
            <p role="alert" className="error">
              Download page locked for {lockedMinutes} min after too many wrong PINs (until {formatDateTime(lockedUntil)}). Every PIN is refused until then.
            </p>
          )}
          <DownloadPinCard initial={{ pin: pin.pin, expiresAt: pin.expiresAt.toISOString(), stepHours: pin.stepHours }} timeZone={TIME_ZONE} />
        </section>
      </div>

      <section className="panel">
        <div className="pad" style={{ padding: 16 }}>
          <h2>Windows PCs by app version</h2>
          <nav className="filters" aria-label="Out of date">
            {current ? <Link href="/devices?update=behind">Out of date ({summary.outOfDate})</Link> : <span className="sub">Nothing is out of date until a release is uploaded.</span>}
          </nav>
        </div>
        {summary.versions.length === 0 ? (
          <p className="empty">No registered Windows PCs yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Version</th>
                <th>PCs</th>
                <th>State</th>
              </tr>
            </thead>
            <tbody>
              {summary.versions.map((v) => (
                <tr key={v.version}>
                  <td className="mono">{v.version}</td>
                  <td className="num">{v.count}</td>
                  <td>{!current ? "—" : v.outOfDate ? <span className="pill warn">Out of date</span> : <span className="pill ok">Current</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="panel">
        <div style={{ padding: 16 }}>
          <h2>Release history</h2>
          <p className="sub">Releases are never deleted; the highest version is the current one.</p>
        </div>
        {releases.length === 0 ? (
          <p className="empty">No releases yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Version</th>
                <th>Size</th>
                <th>SHA-256</th>
                <th>Uploaded</th>
              </tr>
            </thead>
            <tbody>
              {releases.map((r) => (
                <tr key={r.id}>
                  <td className="mono">
                    {r.version} {r.id === current?.id && <span className="pill ok">current</span>}
                  </td>
                  <td className="num">{formatBytes(r.size)}</td>
                  <td className="mono msg">{r.sha256}</td>
                  <td className="num">{formatDateTime(r.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
