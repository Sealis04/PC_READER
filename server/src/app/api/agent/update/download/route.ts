import { getDb } from "@/db";
import { handleUpdateDownload } from "@/lib/agent/update";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(req: Request): Promise<Response> {
  return handleUpdateDownload(req, getDb());
}
