import { requireTestnet } from "../lib/network-config.mjs";
requireTestnet();
// Signed testnet probes. Public evidence only; private keys never leave this process.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import {
  S,
  server,
  call,
  view,
  sac,
  submit,
  tokenBalance,
  evidence,
  save,
  networkPassphrase,
} from "./network.mjs";
const d = JSON.parse(
  readFileSync("deployments/final2-probe-final2.json", "utf8"),
);
const secrets = JSON.parse(
  readFileSync(".demo-secrets/final2-keys.json", "utf8"),
);
const key = (r) => S.Keypair.fromSecret(secrets[r]),
  a = (x) => S.nativeToScVal(x, { type: "address" }),
  n = (x) => S.nativeToScVal(x, { type: "i128" });
const c = d.contracts,
  U = 10_000_000n;
const dir = `docs/evidence/wp0-${new Date().toISOString().replaceAll(":", "-")}`;
const findings = {};
async function raw(asset, method, owner) {
  const account = await server.getAccount(d.addresses.admin);
  const tx = new S.TransactionBuilder(account, {
    fee: "100",
    networkPassphrase,
  })
    .addOperation(new S.Contract(asset).call(method, a(owner)))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(sim)) throw Error(sim.error);
  return S.scValToNative(sim.result.retval);
}
try {
  await call(key("borrower"), c.credit, "deposit_collateral", {
    borrower: d.addresses.borrower,
    amount: 10n * U,
  });
  assert.equal(
    await tokenBalance(key("admin"), c.collateral, c.credit),
    10n * U,
  );
  await call(key("borrower"), c.credit, "withdraw_collateral", {
    borrower: d.addresses.borrower,
    amount: 10n * U,
  });
  findings.F1 = {
    verdict: "Confirmed",
    receiptAndTransfer: true,
    vaultAuthorized: await raw(c.collateral, "authorized", c.credit),
  };
  for (const [label, recipient, code] of [
    ["unauthorized-existing-trustline", d.addresses.issuerDenied, 11],
    ["missing-trustline", d.addresses.admin, 13],
  ]) {
    let rejected = false;
    try {
      await sac(key("borrower"), c.collateral, "transfer", [
        a(d.addresses.borrower),
        a(recipient),
        n(1n),
      ]);
    } catch (err) {
      assert.match(err.message, new RegExp(`Error\\(Contract, #?${code}\\)`));
      rejected = true;
      findings[label] = { stage: "simulation", code, diagnostics: err.message };
    }
    assert.ok(rejected, label);
  }
  findings.F2 = { verdict: "Confirmed", codes: [11, 13] };
  await sac(key("rwaIssuer"), c.collateral, "mint", [a(c.credit), n(100n * U)]);
  await sac(key("rwaIssuer"), c.collateral, "clawback", [
    a(c.credit),
    n(10n * U),
  ]);
  assert.equal(
    await tokenBalance(key("admin"), c.collateral, c.credit),
    90n * U,
  );
  assert.equal(await raw(c.collateral, "authorized", c.credit), true);
  await sac(key("rwaIssuer"), c.collateral, "clawback", [
    a(c.credit),
    n(90n * U),
  ]);
  assert.equal(await tokenBalance(key("admin"), c.collateral, c.credit), 0n);
  assert.equal(await raw(c.collateral, "authorized", c.credit), true);
  findings.F3 = {
    verdict: "Confirmed",
    partialBalance: String(90n * U),
    fullBalance: "0",
    authorizationPreserved: true,
  };
  findings.F4 = {
    verdict: "Confirmed",
    nativeHarness:
      "cargo test -p rwa-credit-line --locked: generated_try_variants",
    successfulDecodedPosition: await view(key("admin"), c.credit, "position", {
      borrower: d.addresses.borrower,
    }),
  };
  findings.F5 = {
    verdict: "Confirmed",
    source:
      "Built-in SAC tests in contracts/credit/src/test.rs; signed F1/F2/F3 probes above",
  };
  const configKey = S.xdr.LedgerKey.configSetting(
    new S.xdr.LedgerKeyConfigSetting({
      configSettingId: S.xdr.ConfigSettingId.configSettingStateArchival,
    }),
  );
  const config = await server.getLedgerEntries(configKey);
  const configJson = config.entries[0].val.toJSON();
  findings.F6 = {
    verdict: "Confirmed",
    network: await server.getNetwork(),
    latestLedger: await server
      .getLatestLedger()
      .then(({ id, sequence, protocolVersion, closeTime }) => ({
        id,
        sequence,
        protocolVersion,
        closeTime,
      })),
    stateArchival: configJson,
    tools: Object.fromEntries(
      [
        ["rustc", ["--version"]],
        ["stellar", ["--version"]],
        ["node", ["--version"]],
        ["pnpm", ["--version"]],
      ].map(([cmd, args]) => [
        cmd,
        execFileSync(cmd, args, { encoding: "utf8" }).trim(),
      ]),
    ),
    sdk: "29.0.1",
    jsSdk: "17.3.0",
    bindings: "Generated from compiled WASM",
    restoration:
      "Signed SDK restoreFootprint path implemented; natural archival acceptance remains separately required",
  };
  let rejected = false;
  try {
    await submit(
      key("usdIssuer"),
      [S.Operation.setOptions({ setFlags: S.AuthRequiredFlag })],
      false,
      "F7 immutable issuer rejects required flag",
    );
  } catch (err) {
    assert.equal(err.stage, "submitted-failure");
    assert.match(JSON.stringify(err.resultXdr.toJSON()), /cant_change/);
    rejected = true;
    findings.F7 = {
      verdict: "Confirmed",
      hash: err.hash,
      result: err.resultXdr.toJSON(),
    };
  }
  assert.ok(rejected, "immutable issuer must reject the flag change");
  const issuer = await fetch(
    `https://horizon-testnet.stellar.org/accounts/${d.addresses.usdIssuer}`,
  ).then((r) => r.json());
  assert.equal(issuer.flags.auth_immutable, true);
  assert.equal(issuer.flags.auth_required, false);
  assert.equal(issuer.flags.auth_revocable, false);
  assert.equal(issuer.flags.auth_clawback_enabled, false);
  await sac(key("borrower"), c.debt, "transfer", [
    a(d.addresses.borrower),
    a(d.addresses.supplier),
    n(1n),
  ]);
  findings.F7.flags = issuer.flags;
  findings.F7.subsequentTransfer = true;
  save(`${dir}/manifest.json`, {
    completed: true,
    network: "testnet",
    deployment: d,
    findings,
    actions: evidence,
  });
  console.log(`WP0 evidence: ${dir}/manifest.json`);
} catch (err) {
  save(`${dir}/manifest.json`, {
    completed: false,
    network: "testnet",
    deployment: d,
    findings,
    actions: evidence,
    error: err.message,
  });
  throw err;
}
