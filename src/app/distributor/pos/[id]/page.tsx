import { notFound } from "next/navigation";
import { DistributorPoView } from "@/components/distributor-po-view";
import { RoleShell } from "@/components/role-shell";
import { deliveriesBack } from "@/lib/deliveries-nav";
import { poIdSchema } from "@/lib/validation/drafts";
import { requireRolePage } from "@/server/auth/guards";
import { getDb } from "@/server/db/client";
import { AppError } from "@/server/errors";
import { todayIst } from "@/lib/dates";
import { transportForPos } from "@/server/services/transport-views";
import { getPo } from "@/server/services/pos";
import { getPoInvoicing } from "@/server/services/provider-invoices";

export const dynamic = "force-dynamic";

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ from?: string; flag?: string }> }) {
  const user = await requireRolePage("DISTRIBUTOR");
  const sp = await searchParams;
  const from = sp.from === "all" ? "all" : "placed";
  const back = sp.from === "deliveries"
    ? deliveriesBack(sp.flag)
    : { href: `/distributor/pos?tab=${from}`, label: from === "all" ? "All POs" : "Placed POs" };
  const id = poIdSchema.safeParse((await params).id);
  if (!id.success) notFound();
  try {
    const db = getDb();
    const po = await getPo(db, user, id.data);
    const invoicing = po.status === "DRAFT" ? undefined : await getPoInvoicing(db, user, id.data);
    const transport = await transportForPos(db, user, id.data);
    return (
      <RoleShell role="DISTRIBUTOR" title="Purchase order" back={back} userName={user.name}>
        <DistributorPoView po={po} invoicing={invoicing} transport={transport} today={todayIst()} />
      </RoleShell>
    );
  } catch (e) {
    if (e instanceof AppError && e.httpStatus === 404) notFound();
    throw e;
  }
}
