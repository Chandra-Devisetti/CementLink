import { NextResponse } from "next/server";
import { poIdSchema } from "@/lib/validation/drafts";
import { createTransportSchema } from "@/lib/validation/transport";
import { enforceActionLimit } from "@/server/auth/action-limit";
import { readJson } from "@/server/auth/http";
import { withAuth } from "@/server/auth/with-auth";
import { getDb } from "@/server/db/client";
import { createTransportRequest } from "@/server/services/transport-requests";

export const runtime = "nodejs";

export const POST = withAuth<{ id: string }>(["DISTRIBUTOR"], async ({ actor, req, params }) => {
  const db = getDb();
  await enforceActionLimit(db, "transport", actor.id);
  const input = createTransportSchema.parse(await readJson(req));
  const data = await createTransportRequest(db, actor, poIdSchema.parse(params.id), input);
  return NextResponse.json({ success: true, data }, { status: 201 });
});
