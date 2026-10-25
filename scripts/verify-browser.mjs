import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { S, server, view, networkPassphrase } from "./network.mjs";
const dir = process.argv[2];
if (!dir) throw Error("Provide the completed browser evidence directory");
const path = `${dir}/manifest.json`,
  manifest = JSON.parse(readFileSync(path, "utf8"));
const d = JSON.parse(
  readFileSync(
    process.env.CREDIT_BROWSER_MANIFEST ?? "deployments/browser-final2.json",
    "utf8",
  ),
);
assert.equal(manifest.completed, true);
assert.deepEqual(manifest.contracts, d.contracts);
assert.deepEqual(manifest.browserErrors, []);
const wasmSha256 = {};
for (const [kind, name] of [
  ["credit", "rwa_credit_line"],
  ["oracle", "mock_nav_oracle"],
]) {
  const hash = createHash("sha256")
    .update(readFileSync(`target/wasm32v1-none/release/${name}.wasm`))
    .digest("hex");
  assert.equal(
    (
      await server.getContractInstance(d.contracts[kind])
    ).executable.value.toString(),
    hash,
  );
  wasmSha256[name] = hash;
}
const claims = [
  ...manifest.confirmedTransactions,
  ...manifest.externalStateTransactions.map((x) => x.hash),
];
const receipts = await Promise.all(
  [...new Set(claims)].map(async (hash) => {
    const r = await server.getTransaction(hash);
    assert.equal(r.status, "SUCCESS");
    const e = S.TransactionBuilder.fromXDR(
        r.envelopeXdr.toXDR("base64"),
        networkPassphrase,
      ),
      tx = e.innerTransaction ?? e;
    assert.equal(tx.operations.length, 1);
    const invoke = tx.operations[0].func.invokeContract,
      contract = S.Address.fromScAddress(invoke.contractAddress).toString();
    const method = Buffer.from(invoke.functionName.bytes).toString("utf8");
    assert.ok(Object.values(d.contracts).includes(contract));
    const role =
      method === "set_authorized"
        ? "rwaIssuer"
        : [
              "publish",
              "accept_nav",
              "set_paused",
              "mark_impaired",
              "set_authorized_liquidator",
            ].includes(method)
          ? "admin"
          : method === "liquidate"
            ? "liquidator"
            : "borrower";
    assert.equal(tx.source, d.addresses[role]);
    return {
      hash,
      contract,
      method,
      source: tx.source,
      role,
      ledger: r.ledger,
      status: r.status,
    };
  }),
);
const position = await view(
  S.Keypair.fromPublicKey(d.addresses.admin),
  d.contracts.credit,
  "position",
  { borrower: d.addresses.borrower },
);
const normalize = (x) =>
  JSON.stringify(x, (_, v) => (typeof v === "bigint" ? String(v) : v));
assert.equal(normalize(position), normalize(manifest.finalPosition));
const video = readdirSync(dir).find((name) => name.endsWith(".webm"));
assert.ok(video);
const media = JSON.parse(
  execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration,size",
      "-of",
      "json",
      `${dir}/${video}`,
    ],
    { encoding: "utf8" },
  ),
);
assert.ok(Number(media.format.duration) > 0);
assert.ok(Number(media.format.size) > 0);
manifest.wasmSha256 = wasmSha256;
manifest.verifiedReceipts = receipts;
manifest.onchainVerifiedAt = new Date().toISOString();
manifest.backupVideo = video;
manifest.recordingTransport =
  "Local Freighter protocol adapter with actual testnet settlement; installed extension proof is separate in final2-freighter.json.";
manifest.video = {
  path: video,
  durationSeconds: Number(media.format.duration),
  bytes: Number(media.format.size),
  sha256: createHash("sha256")
    .update(readFileSync(`${dir}/${video}`))
    .digest("hex"),
};
writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n");
console.log(
  `Verified ${receipts.length} testnet receipts, deployed WASM, final position, and backup video`,
);
