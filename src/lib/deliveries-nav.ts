import { DELIVERY_FLAGS, type DeliveryFlagFilter } from "@/server/services/deliveries";

export type DeliveryChip = DeliveryFlagFilter | "all";

/** Parses an untrusted ?flag value; anything unknown is "no filter". */
export const parseFlag = (v: string | undefined): DeliveryFlagFilter | undefined => DELIVERY_FLAGS.find((f) => f === v);

/** Deliveries list URL for a chip and page; keeps ?flag, omits page 1. */
export function deliveriesHref(active: DeliveryChip, page = 1): string {
  const q = new URLSearchParams();
  if (active !== "all") q.set("flag", active);
  if (page > 1) q.set("page", String(page));
  const s = q.toString();
  return s ? `/distributor/deliveries?${s}` : "/distributor/deliveries";
}

/** "Open PO" link from a Deliveries row: remembers the chip so the PO page can return to it. */
export const poLinkFromDeliveries = (poId: string, active: DeliveryChip): string =>
  `/distributor/pos/${poId}?from=deliveries${active === "all" ? "" : `&flag=${active}`}`;

/** Back link on the PO page when it was opened from Deliveries; a junk flag falls back to plain Deliveries. */
export const deliveriesBack = (flag: string | undefined): { href: string; label: string } => ({ href: deliveriesHref(parseFlag(flag) ?? "all"), label: "Deliveries" });
