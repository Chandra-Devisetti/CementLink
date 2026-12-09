import { NextResponse } from "next/server";
import { z } from "zod";
import { todayIst } from "@/lib/dates";
import { limitSchema, pageSchema } from "@/lib/validation/pagination";
import { withAuth } from "@/server/auth/with-auth";
import { getDb } from "@/server/db/client";
import { DELIVERY_FLAGS, listDeliveries } from "@/server/services/deliveries";

export const runtime = "nodejs";

const querySchema = z.object({ flag: z.enum(DELIVERY_FLAGS).optional(), page: pageSchema, limit: limitSchema });

export const GET = withAuth<Record<string, never>>(["DISTRIBUTOR"], async ({ actor, req }) => {
  const sp = new URL(req.url).searchParams;
  const q = querySchema.parse({ flag: sp.get("flag") ?? undefined, page: sp.get("page") ?? undefined, limit: sp.get("limit") ?? undefined });
  const { rows, total } = await listDeliveries(getDb(), actor, { ...q, today: todayIst() });
  return NextResponse.json({ success: true, data: rows, meta: { total, page: q.page, limit: q.limit } });
});
