// Derived display only. Folds reconciled receipts into the effective onchain approval;
// the controller remains authoritative.
const attempts = {
  approve_payment_pending: ["Approval pending", "warn"],
  approve_payment_failed: ["Approval failed", "bad"],
  pending: ["Payment pending", "warn"],
  failed: ["Payment failed", "bad"],
  revoke_payment_pending: ["Revocation pending", "warn"],
  revoke_payment_failed: ["Revocation failed", "bad"],
};
const settled = [
  "prepared",
  "confirmed",
  "approve_payment_confirmed",
  "revoke_payment_confirmed",
];
export function paymentState(record) {
  const history = record?.history ?? [];
  let authorization = "none",
    versionUsed = false,
    paid = record?.status === "confirmed";
  for (const h of history) {
    if (h?.status !== "confirmed") continue;
    const action = h.action ?? "pay";
    if (action === "approve_payment") {
      authorization = "approved";
      versionUsed = true;
    } else if (action === "revoke_payment") {
      // revoke_payment only removes a stored approval, so revoking before any
      // approval is a no-op and a later approval of that version still holds.
      if (versionUsed) authorization = "revoked";
    } else if (action === "pay") paid = true;
  }
  const status = String(record?.status ?? "prepared");
  const attempt = paid
    ? null
    : (attempts[status] ??
      (settled.includes(status) ? null : [status, "idle"]));
  const tail = history.at(-1);
  const awaiting =
    status.endsWith("pending") &&
    tail?.status === "pending" &&
    (tail.action ?? "pay") === (status.replace(/_?pending$/, "") || "pay");
  const badge = paid
    ? ["Paid to supplier", "ok"]
    : authorization === "approved"
      ? ["Approved onchain", "ok"]
      : authorization === "revoked"
        ? ["Approval revoked", "bad"]
        : ["Prepared", "idle"];
  // The same payment version cannot be approved twice, so a revoked approval has no next step here.
  const next = paid
    ? null
    : status.endsWith("pending")
      ? awaiting
        ? "reconcile"
        : null
      : authorization === "approved"
        ? "pay"
        : authorization === "none"
          ? "approve"
          : null;
  return { authorization, paid, badge, attempt, next };
}
