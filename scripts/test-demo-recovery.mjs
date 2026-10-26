import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  withPriceRecovery,
  restorePriceRecovery,
} from "../lib/demo-price-recovery.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "demo-price-recovery-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return {
    path: join(dir, "nested", "prices.json"),
    snapshot: {
      networkPassphrase: "Test SDF Network ; September 2015",
      oracle: "fixture-oracle",
      timestamp: "1700000000",
      prices: [
        ["collateral", "10782070"],
        ["usd", "10000000"],
      ],
    },
  };
}

test("failed liquidation restores saved prices and timestamps without a source read", async (t) => {
  const { path, snapshot } = fixture(t);
  const failure = new Error("Auction simulation unavailable");
  const published = [];
  await assert.rejects(
    withPriceRecovery(
      path,
      snapshot,
      async (saved) => published.push(saved),
      async () => {
        assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), snapshot);
        throw failure;
      },
    ),
    (error) => error === failure,
  );
  assert.deepEqual(published, [snapshot]);
  assert.equal(existsSync(path), false);
});

test("failed restoration reports both failures and retains a retryable snapshot", async (t) => {
  const { path, snapshot } = fixture(t);
  const failure = new Error("Auction failed");
  const restorationFailure = new Error("Testnet RPC unavailable");
  await assert.rejects(
    withPriceRecovery(
      path,
      snapshot,
      async () => {
        throw restorationFailure;
      },
      async () => {
        throw failure;
      },
    ),
    (error) => {
      assert(error instanceof AggregateError);
      assert.deepEqual(error.errors, [failure, restorationFailure]);
      assert(error.message.includes(path));
      assert.match(error.message, /demo:restore/);
      return true;
    },
  );
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), snapshot);
  let retried = false;
  await restorePriceRecovery(path, async (saved) => {
    retried = true;
    assert.deepEqual(saved, snapshot);
  });
  assert(retried);
  assert.equal(existsSync(path), false);
});

test("an existing recovery snapshot prevents another markdown", async (t) => {
  const { path, snapshot } = fixture(t);
  const pending = withPriceRecovery(
    path,
    snapshot,
    async () => {},
    async () => {
      await assert.rejects(
        withPriceRecovery(
          path,
          { ...snapshot, timestamp: "1800000000" },
          async () => {},
          async () => {
            assert.fail("A second markdown must not start");
          },
        ),
        /demo:restore/,
      );
      assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), snapshot);
    },
  );
  await pending;
});

test("successful liquidation keeps the markdown and clears the recovery snapshot", async (t) => {
  const { path, snapshot } = fixture(t);
  const result = await withPriceRecovery(
    path,
    snapshot,
    async () => {
      assert.fail("Successful liquidation must not restore prices");
    },
    async () => "filled",
  );
  assert.equal(result, "filled");
  assert.equal(existsSync(path), false);
});

test("a failed manual restoration retains the snapshot", async (t) => {
  const { path, snapshot } = fixture(t);
  await assert.rejects(
    withPriceRecovery(
      path,
      snapshot,
      async () => {
        throw Error("Restore unavailable");
      },
      async () => {
        throw Error("Auction failed");
      },
    ),
  );
  await assert.rejects(
    restorePriceRecovery(path, async () => {
      throw Error("Still unavailable");
    }),
    /Still unavailable/,
  );
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), snapshot);
});
