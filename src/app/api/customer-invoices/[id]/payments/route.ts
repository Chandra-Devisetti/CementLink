import { NextResponse } from "next/server";
import { customerInvoiceIdSchema } from "@/lib/validation/customer-invoices";
import { createCustomerPaymentSchema } from "@/lib/validation/customer-payments";
import { enforceActionLimit } from "@/server/auth/action-limit";
import { readJson } from "@/server/auth/http";
import { withAuth } from "@/server/auth/with-auth";
import { getDb } from "@/server/db/client";
import { createCustomerPayment } from "@/server/services/customer-payments";

export const runtime = "nodejs";

export const POST = withAuth<{ id: string }>(["CUSTOMER"], async ({ actor, req, params }) => {
  const db = getDb();
  await enforceActionLimit(db, "customer-payment", actor.id);
  const input = createCustomerPaymentSchema().parse(await readJson(req));
  const data = await createCustomerPayment(db, actor, customerInvoiceIdSchema.parse(params.id), input);
  return NextResponse.json({ success: true, data }, { status: 201 });
});
