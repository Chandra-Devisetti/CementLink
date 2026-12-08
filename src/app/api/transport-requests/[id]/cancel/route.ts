import { NextResponse } from "next/server";
import { cancelTransportSchema, transportIdSchema } from "@/lib/validation/transport";
import { enforceActionLimit } from "@/server/auth/action-limit";
import { readJson } from "@/server/auth/http";
import { withAuth } from "@/server/auth/with-auth";
import { getDb } from "@/server/db/client";
import { cancelTransportRequest } from "@/server/services/transport-requests";

export const runtime = "nodejs";

export const POST = withAuth<{ id: string }>(["DISTRIBUTOR"], async ({ actor, req, params }) => {
  const db = getDb();
  await enforceActionLimit(db, "transport", actor.id);
  const input = cancelTransportSchema.parse(await readJson(req));
  const data = await cancelTransportRequest(db, actor, transportIdSchema.parse(params.id), input);
  return NextResponse.json({ success: true, data });
});
