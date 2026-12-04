import { getDb } from "@/db";
import { handleGetDownloadPin, handleRotateDownloadPin, handleSetDownloadPinStep } from "@/lib/dashboard-updates";

export const dynamic = "force-dynamic";

export function GET(): Promise<Response> {
  return handleGetDownloadPin(getDb());
}

export function POST(): Promise<Response> {
  return handleRotateDownloadPin(getDb());
}

export function PUT(req: Request): Promise<Response> {
  return handleSetDownloadPinStep(req, getDb());
}
