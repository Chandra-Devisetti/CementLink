import { redirect } from "next/navigation";
import { requireRolePage } from "@/server/auth/guards";

export const dynamic = "force-dynamic";

export default async function TransporterHome() {
  await requireRolePage("TRANSPORTER");
  redirect("/transporter/requests");
}
