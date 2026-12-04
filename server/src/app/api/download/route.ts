import { getDb } from "@/db";
import { handleDownloadPin } from "@/lib/download";

export const dynamic = "force-dynamic";

export function POST(req: Request): Promise<Response> {
  return handleDownloadPin(req, getDb());
}
