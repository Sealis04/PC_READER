import { getDb } from "@/db";
import { handleAddressProof } from "@/lib/agent/address-proof";

export const dynamic = "force-dynamic";

export function POST(req: Request): Promise<Response> {
  return handleAddressProof(req, getDb());
}
