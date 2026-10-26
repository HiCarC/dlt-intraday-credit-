import test from "node:test";
import assert from "node:assert/strict";
import { paymentState } from "../frontend/src/payment-state.mjs";
const h = (action, status) => ({ action, status, hash: "a".repeat(64) });
const state = (status, history) => paymentState({ status, history });
test("revocation before approval does not override a later approval", () => {
  const s = state("approve_payment_confirmed", [
    h("revoke_payment", "confirmed"),
    h("approve_payment", "confirmed"),
  ]);
  assert.equal(s.authorization, "approved");
  assert.deepEqual(s.badge, ["Approved onchain", "ok"]);
  assert.equal(s.attempt, null);
  assert.equal(s.next, "pay");
});
test("a lone revocation before approval leaves the payment approvable", () => {
  const s = state("revoke_payment_confirmed", [
    h("revoke_payment", "confirmed"),
  ]);
  assert.equal(s.authorization, "none");
  assert.deepEqual(s.badge, ["Prepared", "idle"]);
  assert.equal(s.next, "approve");
});
test("revocation after approval is effective and has no next step", () => {
  const s = state("revoke_payment_confirmed", [
    h("approve_payment", "confirmed"),
    h("revoke_payment", "confirmed"),
  ]);
  assert.equal(s.authorization, "revoked");
  assert.deepEqual(s.badge, ["Approval revoked", "bad"]);
  assert.equal(s.next, null);
});
test("pending and failed actions keep the last confirmed authorization", () => {
  const pending = state("revoke_payment_pending", [
    h("approve_payment", "confirmed"),
    h("revoke_payment", "pending"),
  ]);
  assert.equal(pending.authorization, "approved");
  assert.deepEqual(pending.badge, ["Approved onchain", "ok"]);
  assert.deepEqual(pending.attempt, ["Revocation pending", "warn"]);
  assert.equal(pending.next, "reconcile");
  const failed = state("revoke_payment_failed", [
    h("approve_payment", "confirmed"),
    h("revoke_payment", "failed"),
  ]);
  assert.equal(failed.authorization, "approved");
  assert.deepEqual(failed.attempt, ["Revocation failed", "bad"]);
  assert.equal(failed.next, "pay");
  const approval = state("approve_payment_failed", [
    h("approve_payment", "failed"),
  ]);
  assert.equal(approval.authorization, "none");
  assert.deepEqual(approval.attempt, ["Approval failed", "bad"]);
  assert.equal(approval.next, "approve");
});
test("a receipt-only pending payment does not point at the approval hash", () => {
  // /payments/receipt marks the record pending without adding history.
  const s = state("pending", [h("approve_payment", "confirmed")]);
  assert.deepEqual(s.badge, ["Approved onchain", "ok"]);
  assert.deepEqual(s.attempt, ["Payment pending", "warn"]);
  assert.equal(s.next, null);
  const reconciled = state("pending", [
    h("approve_payment", "confirmed"),
    h("pay", "pending"),
  ]);
  assert.equal(reconciled.next, "reconcile");
});
test("paid payments have no next action or attempt", () => {
  const s = state("confirmed", [
    h("approve_payment", "confirmed"),
    h("pay", "confirmed"),
  ]);
  assert.equal(s.paid, true);
  assert.deepEqual(s.badge, ["Paid to supplier", "ok"]);
  assert.equal(s.attempt, null);
  assert.equal(s.next, null);
});
test("prepared and unknown statuses", () => {
  const prepared = state("prepared", []);
  assert.deepEqual(prepared.badge, ["Prepared", "idle"]);
  assert.equal(prepared.attempt, null);
  assert.equal(prepared.next, "approve");
  assert.deepEqual(state("archived", []).attempt, ["archived", "idle"]);
  assert.equal(paymentState(undefined).next, "approve");
});
