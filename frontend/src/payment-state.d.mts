export type Tone = "ok" | "warn" | "bad" | "idle";
export type PaymentState = {
  authorization: "none" | "approved" | "revoked";
  paid: boolean;
  badge: [string, Tone];
  attempt: [string, Tone] | null;
  next: "approve" | "pay" | "reconcile" | null;
};
export function paymentState(record: any): PaymentState;
