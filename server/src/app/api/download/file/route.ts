import { getDb } from "@/db";
import { handleDownloadFile } from "@/lib/download";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(req: Request): Promise<Response> {
  return handleDownloadFile(req, getDb());
}
