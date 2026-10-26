import * as S from "@stellar/stellar-sdk";
import {
  requestAccess,
  getNetworkDetails,
  signTransaction,
  signMessage,
} from "@stellar/freighter-api";
import { assemble, bump } from "../../lib/assemble.mjs";
import { waitForConfirmation } from "../../lib/confirmation.mjs";
import { derivePosition, indicativeApr } from "../../lib/blend-view.mjs";
import tspec from "./generated/treasury-spec.json";
import pspec from "./generated/blendPool-spec.json";
import ospec from "./generated/blendFixture-spec.json";
export type Manifest = {
  interfaceVersion: string;
  agent: string;
  guardian: string;
  network: string;
  networkPassphrase: string;
  rpcUrl: string;
  business: string;
  approver: string;
  supplier: string;
  productionEnabled: boolean;
  oraclePricing?: { mode: string; label: string };
  contracts: Record<string, string>;
  assets: Record<string, { label: string; code: string; issuer: string }>;
  wasm: Record<string, string>;
};
const abi = {
  treasury: new S.contract.Spec(tspec),
  pool: new S.contract.Spec(pspec),
  oracle: new S.contract.Spec(ospec),
};
export async function api(path: string, body?: unknown) {
  const r = await fetch(
    "/api/treasury" + path,
    body === undefined
      ? undefined
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
  );
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? `API ${r.status}`);
  return j;
}
export async function connectTreasury(m: Manifest) {
  const r = await requestAccess();
  if (r.error || !r.address)
    throw new Error(r.error?.message ?? "Wallet connection declined");
  await network(m);
  return r.address;
}
async function network(m: Manifest) {
  const n = await getNetworkDetails();
  if (
    n.error ||
    n.networkPassphrase !== m.networkPassphrase ||
    m.interfaceVersion !== "blend-product-v1" ||
    m.network !== "testnet" ||
    m.networkPassphrase !== S.Networks.TESTNET ||
    m.productionEnabled !== false
  )
    throw new Error("Use Stellar Testnet. Production routes remain blocked.");
}
export async function login(m: Manifest, address: string) {
  const c = await api("/challenge", { address });
  const signed = await signMessage(c.message, {
    address,
    networkPassphrase: m.networkPassphrase,
  });
  if (signed.error || !signed.signedMessage || signed.signerAddress !== address)
    throw new Error(signed.error?.message ?? "Login signature declined");
  const signature =
    typeof signed.signedMessage === "string"
      ? signed.signedMessage
      : btoa(String.fromCharCode(...signed.signedMessage));
  return api("/login", { id: c.id, signature });
}
function native(v: any) {
  if (v?.isOk) {
    if (!v.isOk()) throw new Error("Contract rejected read");
    return v.unwrap();
  }
  return v;
}
function operation(
  m: Manifest,
  kind: keyof typeof abi,
  method: string,
  args: object,
) {
  const id =
    kind === "treasury"
      ? m.contracts.controller
      : kind === "pool"
        ? m.contracts.pool
        : m.contracts.services;
  return new S.Contract(id).call(
    method,
    ...abi[kind].funcArgsToScVals(method, args),
  );
}
export async function read(
  m: Manifest,
  kind: keyof typeof abi,
  method: string,
  args: object = {},
) {
  const s = new S.rpc.Server(m.rpcUrl),
    acct = await s.getAccount(m.approver);
  const tx = new S.TransactionBuilder(acct, {
    networkPassphrase: m.networkPassphrase,
    fee: "100",
  })
    .addOperation(operation(m, kind, method, args))
    .setTimeout(60)
    .build();
  const r = await s.simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(r) || !r.result)
    throw new Error(
      "Pool read unavailable: " +
        (S.rpc.Api.isSimulationError(r) ? r.error : "empty result"),
    );
  return native(abi[kind].funcResToNative(method, r.result.retval));
}
async function sac(m: Manifest, id: string, method: string, address: string) {
  const s = new S.rpc.Server(m.rpcUrl),
    acct = await s.getAccount(m.approver);
  const tx = new S.TransactionBuilder(acct, {
    networkPassphrase: m.networkPassphrase,
    fee: "100",
  })
    .addOperation(
      new S.Contract(id).call(
        method,
        S.nativeToScVal(address, { type: "address" }),
      ),
    )
    .setTimeout(60)
    .build();
  const r = await s.simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(r) || !r.result)
    throw new Error("Asset read unavailable");
  return S.scValToNative(r.result.retval);
}
export async function snapshot(m: Manifest) {
  const s = new S.rpc.Server(m.rpcUrl);
  const [positions, config, pool, ledger] = await Promise.all([
    read(m, "treasury", "positions"),
    read(m, "treasury", "config"),
    read(m, "pool", "get_config"),
    s.getLatestLedger(),
  ]);
  const instance = await s.getContractData(
    m.contracts.pool,
    S.xdr.ScVal.scvLedgerKeyContractInstance(),
    S.rpc.Durability.Persistent,
  );
  const actual = (
    instance.val as any
  ).contractData.val.instance.executable.wasmHash.toString("hex");
  if (actual !== m.wasm.pool)
    throw new Error("Pool code identity changed; operations blocked");
  if (pool.oracle !== m.contracts.services)
    throw new Error(
      "Oracle configuration changed; inspect the selected pool before quoting",
    );
  const oracleDecimals = await read(m, "oracle", "decimals");
  const rows = await Promise.all(
    ["collateral", "usd", "usdt"].map(async (key) => {
      const id = m.contracts[key];
      const [reserve, price, cash, wallet] = await Promise.all([
        read(m, "pool", "get_reserve", { asset: id }),
        read(m, "oracle", "lastprice", {
          asset: { tag: "Stellar", values: [id] },
        }),
        sac(m, id, "balance", m.contracts.pool),
        sac(m, id, "balance", m.business),
      ]);
      return {
        key,
        id,
        reserve,
        price,
        cash,
        wallet,
        apr: indicativeApr(reserve),
      };
    }),
  );
  const custodyAuthorization = await Promise.all(
    [m.contracts.pool, m.contracts.controller, m.business].map((address) =>
      sac(m, m.contracts.collateral, "authorized", address),
    ),
  );
  const view = derivePosition(
    rows,
    positions,
    Number(ledger.closeTime),
    pool.status,
    config.paused,
    oracleDecimals,
    pool.min_collateral,
  );
  if (!custodyAuthorization[0] || !custodyAuthorization[1])
    for (const r of view.rows) r.indicativeAvailable = null;
  if (custodyAuthorization.some((a) => !a))
    for (const r of view.rows) r.indicativeWithdrawable = null;
  let auction = null,
    auctionError = null;
  try {
    const auctionKey = S.xdr.ScVal.scvVec([
      S.nativeToScVal("Auction", { type: "symbol" }),
      S.xdr.ScVal.scvMap([
        new S.xdr.ScMapEntry({
          key: S.nativeToScVal("auct_type", { type: "symbol" }),
          val: S.nativeToScVal(0, { type: "u32" }),
        }),
        new S.xdr.ScMapEntry({
          key: S.nativeToScVal("user", { type: "symbol" }),
          val: S.nativeToScVal(m.contracts.controller, { type: "address" }),
        }),
      ]),
    ]);
    const entry = await s.getLedgerEntries(
      S.xdr.LedgerKey.contractData(
        new S.xdr.LedgerKeyContractData({
          contract: new S.Address(m.contracts.pool).toScAddress(),
          key: auctionKey,
          durability: S.xdr.ContractDataDurability.temporary,
        }),
      ),
    );
    if (entry.entries.length)
      auction = await read(m, "pool", "get_auction", {
        auction_type: 0,
        user: m.contracts.controller,
      });
  } catch (e) {
    auctionError = String(e);
  }
  return {
    ...view,
    oracleDecimals,
    custodyAuthorization,
    positions,
    config,
    pool,
    ledger: ledger.sequence,
    at: new Date().toISOString(),
    auction,
    auctionError,
  };
}
export function paymentArgs(p: any) {
  const bytes = (hex: string) => {
    if (!/^[a-f0-9]{64}$/.test(hex))
      throw new Error(
        "Invalid 32-byte payment binding; prepare a new valid payment record",
      );
    return Uint8Array.from(hex.match(/../g)!, (x) => parseInt(x, 16));
  };
  return {
    ...p,
    amount: BigInt(p.amount),
    expires: BigInt(p.expires),
    network: bytes(p.network),
    invoice: bytes(p.invoice),
    nonce: bytes(p.nonce),
  };
}
export async function status(m: Manifest, hash: string) {
  const r = await new S.rpc.Server(m.rpcUrl).getTransaction(hash);
  return {
    hash,
    stage:
      r.status === "SUCCESS"
        ? "confirmed"
        : r.status === "FAILED"
          ? "failed"
          : "pending",
  } as { hash: string; stage: "confirmed" | "failed" | "pending" };
}
export async function transact(
  m: Manifest,
  signer: string,
  method: string,
  args: object,
  onSubmitted: (h: string) => void,
) {
  await network(m);
  const s = new S.rpc.Server(m.rpcUrl),
    acct = await s.getAccount(signer);
  const tx = new S.TransactionBuilder(acct, {
    networkPassphrase: m.networkPassphrase,
    fee: "10000",
  })
    .addOperation(operation(m, "treasury", method, args))
    .setTimeout(180)
    .build();
  const sim = await s.simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(sim))
    throw new Error(`Blend/controller simulation rejected: ${sim.error}`);
  const built = assemble(tx, sim);
  const sign = async (xdr: string) => {
    const r = await signTransaction(xdr, {
      networkPassphrase: m.networkPassphrase,
      address: signer,
    });
    if (r.error || !r.signedTxXdr)
      throw new Error(r.error?.message ?? "Signature cancelled");
    return S.TransactionBuilder.fromXDR(r.signedTxXdr, m.networkPassphrase);
  };
  let signed = await sign(built.transaction.toXDR());
  if (built.feeBump)
    signed = await sign(bump(signed as S.Transaction, signer).toXDR());
  const hash = Array.from(signed.hash(), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  onSubmitted(hash);
  try {
    const r = await s.sendTransaction(signed);
    if (r.status === "ERROR") return { hash, stage: "failed" as const };
  } catch {
    return { hash, stage: "pending" as const };
  }
  return waitForConfirmation(
    hash,
    (h) => status(m, h),
    () => new Promise((r) => setTimeout(r, 1500)),
    40,
  );
}
export async function trustSyntheticAssets(
  m: Manifest,
  signer: string,
  onSubmitted: (hash: string) => void,
) {
  await network(m);
  // The supplier needs the debt-asset trustlines to receive payments.
  if (signer !== m.business && signer !== m.supplier)
    throw new Error("Connect the configured business or supplier wallet");
  const rpc = new S.rpc.Server(m.rpcUrl),
    account = await rpc.getAccount(signer);
  const horizon = await fetch(
    `https://horizon-testnet.stellar.org/accounts/${signer}`,
  );
  if (!horizon.ok) throw new Error("Wallet account unavailable");
  const state = await horizon.json();
  let builder = new S.TransactionBuilder(account, {
      networkPassphrase: m.networkPassphrase,
      fee: "10000",
    }).setTimeout(180),
    count = 0;
  for (const key of ["collateral", "usd", "usdt"]) {
    const asset = m.assets[key];
    if (
      !state.balances.some(
        (b: any) =>
          b.asset_code === asset.code && b.asset_issuer === asset.issuer,
      )
    ) {
      builder = builder.addOperation(
        S.Operation.changeTrust({
          asset: new S.Asset(asset.code, asset.issuer),
        }),
      );
      count++;
    }
  }
  if (!count) throw new Error("Synthetic asset trustlines already exist");
  const signed = await signTransaction(builder.build().toXDR(), {
    address: signer,
    networkPassphrase: m.networkPassphrase,
  });
  if (signed.error || !signed.signedTxXdr)
    throw new Error(signed.error?.message ?? "Trustline signature cancelled");
  const tx = S.TransactionBuilder.fromXDR(
    signed.signedTxXdr,
    m.networkPassphrase,
  );
  const hash = Array.from(tx.hash(), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  onSubmitted(hash);
  try {
    const r = await rpc.sendTransaction(tx);
    if (r.status === "ERROR") return { hash, stage: "failed" as const };
  } catch {
    return { hash, stage: "pending" as const };
  }
  return waitForConfirmation(
    hash,
    (h) => status(m, h),
    () => new Promise((r) => setTimeout(r, 1500)),
    40,
  );
}
