import { DeliveriesView } from "@/components/deliveries-view";
import { RoleShell } from "@/components/role-shell";
import { todayIst } from "@/lib/dates";
import { parseFlag } from "@/lib/deliveries-nav";
import { pageSchema } from "@/lib/validation/pagination";
import { requireRolePage } from "@/server/auth/guards";
import { getDb } from "@/server/db/client";
import { listDeliveries } from "@/server/services/deliveries";

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<{ flag?: string; page?: string }> }) {
  const user = await requireRolePage("DISTRIBUTOR");
  const sp = await searchParams;
  const requested = sp.flag;
  const page = pageSchema.catch(1).parse(sp.page);
  const limit = 20;
  const flag = parseFlag(requested);
  const args = { flag, limit, today: todayIst() };
  const first = await listDeliveries(getDb(), user, { ...args, page });
  const last = Math.max(1, Math.ceil(first.total / limit));
  // Past the end: clamp to the last page rather than showing an empty list.
  const shown = Math.min(page, last);
  const { rows, total } = shown === page ? first : await listDeliveries(getDb(), user, { ...args, page: shown });
  return (
    <RoleShell role="DISTRIBUTOR" title="Deliveries" userName={user.name}>
      <DeliveriesView rows={rows} total={total} active={flag ?? "all"} page={shown} limit={limit} />
    </RoleShell>
  );
}
