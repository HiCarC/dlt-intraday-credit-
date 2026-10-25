import test from "node:test";
import assert from "node:assert/strict";
import { availableCredit, collateralQuote } from "../lib/credit-view.mjs";
import { waitForConfirmation } from "../lib/confirmation.mjs";
const U = 10000000n;
const state = () => ({
  position: { impaired: false },
  config: { paused: false },
  custody: { authorized: true, shortfall: 0n },
  nav: { error: null },
  supplier: true,
  available: 800n * U,
  liquidity: 100n * U,
});
test("available credit is capped by liquidity; failures stay unavailable", () => {
  assert.equal(availableCredit(state()), 100n * U);
  assert.equal(availableCredit({ ...state(), liquidity: 0n }), 0n);
  assert.equal(availableCredit({ ...state(), available: 0n }), 0n);
  for (const key of [
    "position",
    "config",
    "custody",
    "nav",
    "liquidity",
    "available",
  ]) {
    assert.equal(
      availableCredit({ ...state(), [key]: { error: "RPC unavailable" } }),
      undefined,
    );
  }
  assert.equal(availableCredit({ ...state(), supplier: false }), undefined);
  assert.equal(
    availableCredit({
      ...state(),
      custody: { authorized: false, shortfall: 0n },
    }),
    0n,
  );
  assert.equal(
    availableCredit({ ...state(), position: { impaired: true } }),
    0n,
  );
});
test("liquidation quote uses floor integer rounding", () => {
  assert.equal(collateralQuote(500n * U, 8500000n, 200), 600n * U);
  assert.equal(collateralQuote(1n, 8500000n, 200), 1n);
  assert.equal(collateralQuote(1n, 10500000n, 200), 0n);
  assert.equal(collateralQuote(1n, 0n, 200), undefined);
  assert.equal(collateralQuote(0n, U, 200), undefined);
});
test("pending polling can later confirm without resubmitting", async () => {
  let reads = 0;
  const result = await waitForConfirmation(
    "hash",
    async () => ({
      hash: "hash",
      stage: ++reads === 2 ? "confirmed" : "pending",
    }),
    async () => {},
    3,
  );
  assert.equal(result.stage, "confirmed");
  assert.equal(reads, 2);
});
test("RPC errors and timeout preserve unknown status and original hash", async () => {
  const result = await waitForConfirmation(
    "original",
    async () => {
      throw Error("RPC down");
    },
    async () => {},
    2,
  );
  assert.deepEqual(result, { hash: "original", stage: "pending" });
});
test("submitted failure is distinct from pending", async () => {
  assert.equal(
    (
      await waitForConfirmation(
        "h",
        async () => ({ hash: "h", stage: "failed" }),
        async () => {},
      )
    ).stage,
    "failed",
  );
});
