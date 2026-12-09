import { NextResponse } from "next/server";
import { customerPaymentQuerySchema } from "@/lib/validation/customer-payments";
import { withAuth } from "@/server/auth/with-auth";
import { getDb } from "@/server/db/client";
import { listCustomerPayments } from "@/server/services/customer-payments";

export const runtime = "nodejs";

export const GET = withAuth<Record<string, never>>(["CUSTOMER", "DISTRIBUTOR"], async ({ actor, req }) => {
  const sp = new URL(req.url).searchParams;
  const q = customerPaymentQuerySchema.parse({ page: sp.get("page") ?? undefined, limit: sp.get("limit") ?? undefined });
  const { rows, total } = await listCustomerPayments(getDb(), actor, q);
  return NextResponse.json({ success: true, data: rows, meta: { total, page: q.page, limit: q.limit } });
});
