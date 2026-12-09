export const DELIVERY_FLAGS = ["needs_transport", "at_risk", "in_transit"] as const;
export type DeliveryFlagFilter = (typeof DELIVERY_FLAGS)[number];
