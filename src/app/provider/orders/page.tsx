import { PoList } from "@/components/po-list";
import { RoleShell } from "@/components/role-shell";
import { requireRolePage } from "@/server/auth/guards";
import { getDb } from "@/server/db/client";
import { listPos } from "@/server/services/pos";
import { transportReadyPoIds } from "@/server/services/transport-views";

export const dynamic = "force-dynamic";

export default async function Page() {
  const user = await requireRolePage("PROVIDER");
  const db = getDb();
  const { rows, total } = await listPos(db, user, { page: 1, limit: 50 });
  const ready = await transportReadyPoIds(db, user, rows.filter((p) => p.status === "ACCEPTED").map((p) => p.id));
  return (
    <RoleShell role="PROVIDER" title="Orders" userName={user.name}>
      <PoList pos={rows} total={total} role="PROVIDER" transportReady={ready} />
    </RoleShell>
  );
}
