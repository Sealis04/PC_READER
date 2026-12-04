import { getDb } from "@/db";
import { formatBytes } from "@/lib/format";
import { currentRelease } from "@/lib/releases";
import { safeBranding } from "@/lib/settings";
import { DownloadForm } from "./download-form";

export const dynamic = "force-dynamic";

export const metadata = { title: "Download PC_READER" };

const ERRORS: Record<string, string> = {
  invalid_token: "That download link is not valid. Type the download PIN again.",
  expired_token: "That download link has expired (links last 10 minutes). Type the download PIN again.",
  release_changed: "A newer version was uploaded meanwhile. Type the download PIN again to get it.",
};

// Public (Cloudflare Access bypass): the PC_READER installer for a new PC, behind the download PIN that IT
// reads on the dashboard's App updates page.
export default async function DownloadPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const db = getDb();
  const [release, { name }] = await Promise.all([currentRelease(db), safeBranding(() => db)]);
  return (
    <>
      <div>
        <h1>Download PC_READER</h1>
        <p className="sub">The {name} device inventory app for Windows. Ask IT for the download PIN.</p>
      </div>
      <section className="panel pad" style={{ maxWidth: 560 }}>
        {release ? (
          <>
            <p style={{ marginTop: 0 }}>
              Version <span className="mono">{release.version}</span> · {formatBytes(release.size)}
            </p>
            <DownloadForm initialError={error ? (ERRORS[error] ?? null) : null} />
            <details style={{ marginTop: 12 }}>
              <summary>SHA-256 of the file</summary>
              <p className="mono" style={{ overflowWrap: "anywhere" }}>
                {release.sha256}
              </p>
            </details>
          </>
        ) : (
          <p className="empty">No installer yet. IT has not uploaded one.</p>
        )}
      </section>
    </>
  );
}
