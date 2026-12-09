import { NextResponse } from "next/server";
import { z } from "zod";
import { limitSchema, pageSchema } from "@/lib/validation/pagination";
import { withAuth } from "@/server/auth/with-auth";
import { getDb } from "@/server/db/client";
import { TRANSPORT_STATUSES } from "@/server/db/schema";
import { listForDistributor, listForTransporter } from "@/server/services/transport-views";

export const runtime = "nodejs";

const querySchema = z.object({ status: z.enum(TRANSPORT_STATUSES).optional(), page: pageSchema, limit: limitSchema });

export const GET = withAuth<Record<string, never>>(["DISTRIBUTOR", "TRANSPORTER"], async ({ actor, req }) => {
  const sp = new URL(req.url).searchParams;
  const q = querySchema.parse({ status: sp.get("status") ?? undefined, page: sp.get("page") ?? undefined, limit: sp.get("limit") ?? undefined });
  const list = actor.role === "TRANSPORTER" ? listForTransporter : listForDistributor;
  const { rows, total } = await list(getDb(), actor, q);
  return NextResponse.json({ success: true, data: rows, meta: { total, page: q.page, limit: q.limit } });
});
