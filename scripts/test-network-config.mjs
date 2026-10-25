import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Networks, Asset } from "@stellar/stellar-sdk";
import {
  networkConfig,
  validateDeployment,
  assertRpcNetwork,
  explorerUrl,
  requireTestnet,
} from "../lib/network-config.mjs";
const original = JSON.parse(
  readFileSync("frontend/public/deployment.json", "utf8"),
);
const clone = () => structuredClone(original);
test("testnet manifest validates and explorer links stay on its network", () => {
  validateDeployment(clone());
  assert.match(
    explorerUrl(original, "tx", "a".repeat(64)),
    /explorer\/testnet\/tx\//,
  );
});
test("reject mismatched passphrase and asset identity", () => {
  const d = clone();
  d.networkPassphrase = Networks.PUBLIC;
  assert.throws(() => validateDeployment(d), /passphrase/);
  const other = clone();
  other.assets.collateral.code = "OTHER";
  assert.throws(() => validateDeployment(other), /SAC identity/);
});
test("mainnet needs explicit endpoint, matching SAC derivation and demo label", () => {
  assert.throws(() => networkConfig("mainnet"), /explicit HTTPS/);
  const d = clone();
  Object.assign(d, networkConfig("mainnet", "https://rpc.example.com"));
  for (const kind of ["collateral", "debt"])
    d.contracts[kind] = new Asset(
      d.assets[kind].code,
      d.assets[kind].issuer,
    ).contractId(d.networkPassphrase);
  for (const kind of ["collateral", "debt"])
    d.assets[kind].sac = d.contracts[kind];
  assert.throws(() => validateDeployment(d), /explicitly labelled/);
  d.purpose = "mock-asset-demonstration";
  validateDeployment(d);
  assert.match(
    explorerUrl(d, "contract", d.contracts.credit),
    /explorer\/public\/contract\//,
  );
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
test("invalid RPCs and deployment roles fail closed", () => {
  for (const url of [
    "http://rpc.example.com",
    "https://user:password@rpc.example.com",
  ])
    assert.throws(() => networkConfig("testnet", url), /HTTPS/);
  const d = clone();
  d.addresses.borrower = d.addresses.admin;
  assert.throws(() => validateDeployment(d), /distinct/);
  const wrong = clone();
  wrong.contracts.debt = wrong.contracts.collateral;
  assert.throws(() => validateDeployment(wrong), /distinct/);
});
test("destructive demo scenarios cannot run in mainnet mode", () => {
  assert.throws(() => requireTestnet("mainnet"), /testnet-only/);
  requireTestnet("testnet");
});
test("operator rejects conflicting profiles without changing network", async () => {
  const { configureDeployment } = await import("../lib/operator.mjs");
  const before = process.env.STELLAR_NETWORK;
  process.env.STELLAR_NETWORK = "mainnet";
  try {
    assert.throws(() => configureDeployment(clone()), /differs from manifest/);
  } finally {
    if (before === undefined) delete process.env.STELLAR_NETWORK;
    else process.env.STELLAR_NETWORK = before;
  }
});
