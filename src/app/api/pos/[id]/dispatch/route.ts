import { NextResponse } from "next/server";
import { poIdSchema } from "@/lib/validation/drafts";
import { dispatchSchema } from "@/lib/validation/po-lifecycle";
import { AppError } from "@/server/errors";
import { enforceActionLimit } from "@/server/auth/action-limit";
import { readJson } from "@/server/auth/http";
import { withAuth } from "@/server/auth/with-auth";
import { getDb } from "@/server/db/client";
import { dispatchPo } from "@/server/services/po-provider";

export const runtime = "nodejs";

export const POST = withAuth<{ id: string }>(["PROVIDER"], async ({ actor, req, params }) => {
  const db = getDb();
  await enforceActionLimit(db, "po", actor.id);
  const parsed = dispatchSchema.safeParse(await readJson(req));
  if (!parsed.success) {
    // Old free-text fields (vehicleNo, driverPhone, anything unknown) are refused outright with 422.
    const extra = parsed.error.issues.find((i) => i.code === "unrecognized_keys");
    if (extra) {
      const fields: Record<string, string> = {};
      for (const i of parsed.error.issues) fields[i.path.join(".") || "_"] ??= i.code === "unrecognized_keys" ? "Unknown fields are not accepted" : i.message;
      throw new AppError("VALIDATION", "Vehicle and driver come from the accepted transport request", 422, undefined, fields);
    }
    throw parsed.error;
  }
  const input = parsed.data;
  const data = await dispatchPo(db, actor, poIdSchema.parse(params.id), input);
  return NextResponse.json({ success: true, data }, { status: 201 });
});
