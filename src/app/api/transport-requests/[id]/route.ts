import { NextResponse } from "next/server";
import { editTransportSchema, transportIdSchema } from "@/lib/validation/transport";
import { enforceActionLimit } from "@/server/auth/action-limit";
import { readJson } from "@/server/auth/http";
import { withAuth } from "@/server/auth/with-auth";
import { getDb } from "@/server/db/client";
import { editTransportRequest } from "@/server/services/transport-requests";
import { getForDistributor, getForTransporter } from "@/server/services/transport-views";

export const runtime = "nodejs";

export const GET = withAuth<{ id: string }>(["DISTRIBUTOR", "TRANSPORTER"], async ({ actor, params }) => {
  const get = actor.role === "TRANSPORTER" ? getForTransporter : getForDistributor;
  const data = await get(getDb(), actor, transportIdSchema.parse(params.id));
  return NextResponse.json({ success: true, data });
});

export const PATCH = withAuth<{ id: string }>(["DISTRIBUTOR"], async ({ actor, req, params }) => {
  const db = getDb();
  await enforceActionLimit(db, "transport", actor.id);
  const input = editTransportSchema.parse(await readJson(req));
  const data = await editTransportRequest(db, actor, transportIdSchema.parse(params.id), input);
  return NextResponse.json({ success: true, data });
});
