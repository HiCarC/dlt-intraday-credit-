// Verify the real extension's admin role on an isolated zero-debt fixture.
// Borrower/issuer setup and final withdrawal use local CLI testnet keys.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  S,
  server,
  deploy,
  call,
  view,
  sac,
  tokenBalance,
  save,
  evidence,
  networkPassphrase,
} from "./network.mjs";
const base = JSON.parse(readFileSync("deployments/interactive.json", "utf8"));
const secrets = JSON.parse(readFileSync(".demo-secrets/keys.json", "utf8"));
const key = (role) => S.Keypair.fromSecret(secrets[role]);
const mode = process.argv[2];
const addr = (v) => S.nativeToScVal(v, { type: "address" });
const U = 10000000n;
if (mode === "setup") {
  const admin = process.argv[3];
  assert.ok(S.StrKey.isValidEd25519PublicKey(admin ?? ""));
  assert.ok(
    !Object.values(base.addresses).includes(admin),
    "Use a distinct real-wallet admin",
  );
  await server.getAccount(admin);
  const credit = await deploy(key("admin"), "credit", {
    admin,
    borrower: base.addresses.borrower,
    collateral_asset: base.contracts.collateral,
    debt_asset: base.contracts.debt,
    oracle: base.contracts.oracle,
    risk_config: {
      ...base.risk,
      nav_max_age_seconds: BigInt(base.risk.nav_max_age_seconds),
      initial_nav_anchor: BigInt(base.risk.initial_nav_anchor),
    },
  });
  await sac(key("rwaIssuer"), base.contracts.collateral, "set_authorized", [
    addr(credit),
    S.nativeToScVal(true),
  ]);
  await sac(key("rwaIssuer"), base.contracts.collateral, "mint", [
    addr(base.addresses.borrower),
    S.nativeToScVal(100n * U, { type: "i128" }),
  ]);
  await call(key("borrower"), credit, "deposit_collateral", {
    borrower: base.addresses.borrower,
    amount: 100n * U,
  });
  await sac(key("rwaIssuer"), base.contracts.collateral, "set_authorized", [
    addr(credit),
    S.nativeToScVal(false),
  ]);
  const d = {
    ...base,
    fixture: "freighter-admin",
    createdAt: new Date().toISOString(),
    addresses: { ...base.addresses, admin },
    contracts: { ...base.contracts, credit },
  };
  save("deployments/freighter-admin.json", d);
  save("deployments/freighter-admin-setup-evidence.json", {
    completed: true,
    signingMode:
      "CLI borrower and issuer setup; real extension admin has not signed yet",
    actions: evidence,
  });
  save("frontend/public/deployment.json", d);
  console.log(
    "Admin fixture ready. Connect existing Freighter account and reconcile custody.",
  );
} else {
  const d = JSON.parse(
    readFileSync("deployments/freighter-admin.json", "utf8"),
  );
  if (mode === "restore") {
    const p = await view(key("admin"), d.contracts.credit, "position", {
      borrower: d.addresses.borrower,
    });
    assert.equal(p.impaired, true);
    assert.equal(p.debt_amount, 0n);
    await sac(key("rwaIssuer"), d.contracts.collateral, "set_authorized", [
      addr(d.contracts.credit),
      S.nativeToScVal(true),
    ]);
    save("deployments/freighter-admin-restore-evidence.json", {
      signingMode: "CLI issuer reauthorization",
      actions: evidence,
    });
  } else if (mode === "verify") {
    const receipts = [];
    for (const [method, hash] of [
      ["reconcile_collateral", process.argv[3]],
      ["approve_collateral_release", process.argv[4]],
    ]) {
      assert.match(hash ?? "", /^[a-f0-9]{64}$/);
      const result = await server.getTransaction(hash);
      assert.equal(result.status, "SUCCESS");
      const envelope = S.TransactionBuilder.fromXDR(
        result.envelopeXdr.toXDR("base64"),
        networkPassphrase,
      );
      const tx = envelope.innerTransaction ?? envelope;
      assert.equal(tx.source, d.addresses.admin);
      assert.equal(tx.operations.length, 1);
      const invoke = tx.operations[0].func.invokeContract;
      assert.equal(
        S.Address.fromScAddress(invoke.contractAddress).toString(),
        d.contracts.credit,
      );
      assert.equal(
        Buffer.from(invoke.functionName.bytes).toString("utf8"),
        method,
      );
      assert.equal(invoke.args.length, 0);
      receipts.push({
        method,
        hash,
        ledger: result.ledger,
        status: result.status,
        source: tx.source,
        signingMode: "Installed Freighter native UI",
      });
    }
    assert.equal(
      await view(key("admin"), d.contracts.credit, "release_approved"),
      true,
    );
    const before = await tokenBalance(
      key("admin"),
      d.contracts.collateral,
      d.addresses.borrower,
    );
    await call(
      key("borrower"),
      d.contracts.credit,
      "withdraw_recovered_collateral",
      { borrower: d.addresses.borrower },
    );
    assert.equal(
      await tokenBalance(
        key("admin"),
        d.contracts.collateral,
        d.addresses.borrower,
      ),
      before + 100n * U,
    );
    const p = await view(key("admin"), d.contracts.credit, "position", {
      borrower: d.addresses.borrower,
    });
    assert.equal(p.collateral_amount, 0n);
    assert.equal(p.debt_amount, 0n);
    assert.equal(p.impaired, true);
    assert.equal(
      await view(key("admin"), d.contracts.credit, "release_approved"),
      false,
    );
    const hash = createHash("sha256")
      .update(readFileSync("target/wasm32v1-none/release/rwa_credit_line.wasm"))
      .digest("hex");
    assert.equal(
      (
        await server.getContractInstance(d.contracts.credit)
      ).executable.value.toString(),
      hash,
    );
    save("deployments/freighter-admin-evidence.json", {
      completed: true,
      verifiedAt: new Date().toISOString(),
      contracts: d.contracts,
      admin: d.addresses.admin,
      borrower: d.addresses.borrower,
      creditWasmSha256: hash,
      receipts,
      cliBorrowerWithdrawal: evidence,
      finalPosition: p,
      scope:
        "Real extension admin reconciliation and release approval on a separate zero-debt fixture. Borrower and issuer actions here use CLI keys. Real extension borrower actions are independently verified on the borrower fixture.",
    });
    console.log(
      "Verified real Freighter admin signatures, approval consumption, collateral delivery, retained impairment, and deployed code identity.",
    );
  } else
    throw Error(
      "Use setup ADMIN_PUBLIC_ADDRESS | restore | verify RECONCILE_HASH APPROVAL_HASH",
    );
}
