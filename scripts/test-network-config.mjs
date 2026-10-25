import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Networks } from "@stellar/stellar-sdk";
import { networkConfig, assertRpcNetwork } from "../lib/network-config.mjs";
const original = JSON.parse(
  readFileSync("frontend/public/deployment.json", "utf8"),
);
test("mainnet needs an explicit endpoint", () => {
  assert.throws(() => networkConfig("mainnet"), /explicit HTTPS/);
});
test("wrong RPC network fails before transaction work", async () => {
  await assert.rejects(
    assertRpcNetwork(
      { getNetwork: async () => ({ passphrase: Networks.PUBLIC }) },
      original,
    ),
    /RPC network/,
  );
  await assertRpcNetwork(
    { getNetwork: async () => ({ passphrase: Networks.TESTNET }) },
    original,
  );
});
test("invalid RPCs fail closed", () => {
  for (const url of [
    "http://rpc.example.com",
    "https://user:password@rpc.example.com",
  ])
    assert.throws(() => networkConfig("testnet", url), /HTTPS/);
});
