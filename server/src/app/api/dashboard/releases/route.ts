import { getDb } from "@/db";
import { handleListReleases, handleUploadRelease } from "@/lib/dashboard-updates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(): Promise<Response> {
  return handleListReleases(getDb());
}

export function POST(req: Request): Promise<Response> {
  return handleUploadRelease(req, getDb());
}
