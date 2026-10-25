import { assemble, bump } from "../../lib/assemble.mjs";
import * as S from "@stellar/stellar-sdk";
import {
  requestAccess,
  getNetworkDetails,
  signTransaction,
} from "@stellar/freighter-api";
import creditSpec from "./generated/credit-spec.json";
import oracleSpec from "./generated/oracle-spec.json";
export type Deployment = {
  rpcUrl: string;
  networkPassphrase: string;
  fixture: string;
  addresses: Record<string, string>;
  contracts: Record<"credit" | "oracle" | "collateral" | "debt", string>;
};
export type Kind = "credit" | "oracle";
export const specs = {
  credit: new S.contract.Spec(creditSpec),
  oracle: new S.contract.Spec(oracleSpec),
};
export const names = [
  "",
  "Unauthorized",
  "InvalidConfig",
  "InvalidAmount",
  "InvalidAddress",
  "ContractPaused",
  "PositionImpaired",
  "InvoiceAlreadyUsed",
  "InsufficientCollateral",
  "ExceedsMaxLtv",
  "InsufficientLiquidity",
  "InsufficientDebt",
  "UnauthorizedLiquidator",
  "PositionHealthy",
  "NavUnavailable",
  "NavStale",
  "NavInvalid",
  "NavDeviationTooLarge",
  "ArithmeticOverflow",
  "BorrowerNotApproved",
  "SupplierNotApproved",
  "IssuerUnauthorized",
  "CollateralShortfall",
  "NavFuture",
  "NavNotAccepted",
  "NavTimestampRegression",
  "TokenInvocationFailed",
  "NavPaused",
];
export function format(value: unknown) {
  if (typeof value !== "bigint") return String(value ?? "—");
  const magnitude = value < 0n ? -value : value;
  const whole = magnitude / 10_000_000n;
  const fraction = (magnitude % 10_000_000n)
    .toString()
    .padStart(7, "0")
    .replace(/0+$/, "");
  const text = fraction ? `${whole}.${fraction}` : whole.toString();
  return value < 0n ? `-${text}` : text;
}
export const amount = (v: string) => {
  if (!/^\d+(\.\d{1,7})?$/.test(v))
    throw new Error("Enter a positive amount with at most 7 decimals.");
  const [whole, fraction = ""] = v.split(".");
  const n = BigInt(whole) * 10_000_000n + BigInt(fraction.padEnd(7, "0"));
  if (n <= 0n) throw new Error("Amount must be positive.");
  return n;
};
export const short = (v: string) =>
  v ? `${v.slice(0, 7)}…${v.slice(-5)}` : "Disconnected";
export const pretty = (v: unknown) =>
  JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2);
const explanations: Record<string, string> = {
  ContractPaused: "The credit line is paused. Repayment remains available.",
  PositionImpaired:
    "This position is impaired. New borrowing and collateral transfers are blocked.",
  InvoiceAlreadyUsed:
    "This invoice reference has already funded a supplier payment.",
  ExceedsMaxLtv:
    "The requested action would exceed the maximum loan-to-value ratio.",
  InsufficientLiquidity:
    "The vault does not have enough Mock USD for this payment.",
  InsufficientDebt:
    "The repayment amount exceeds the outstanding debt, or no debt exists.",
  UnauthorizedLiquidator: "The protocol has not approved this liquidator.",
  PositionHealthy: "The position does not meet the liquidation condition.",
  IssuerUnauthorized:
    "The collateral issuer has not authorized the required holder or vault.",
  CollateralShortfall:
    "Actual vault collateral is below the recorded amount. Admin reconciliation is required.",
  NavUnavailable: "The oracle observation could not be read.",
  NavStale: "The latest NAV observation is too old.",
  NavInvalid: "The latest NAV has an invalid price or decimal precision.",
  NavDeviationTooLarge: "The latest NAV exceeds the permitted deviation band.",
  NavFuture: "The latest NAV timestamp is in the future.",
  NavNotAccepted:
    "The admin must accept the latest valid NAV before valuation can resume.",
  NavTimestampRegression: "The latest NAV predates the accepted observation.",
  NavPaused: "The NAV oracle is paused.",
  SupplierNotApproved: "The admin has not approved this supplier.",
  TokenInvocationFailed:
    "A token transfer failed. No balances or position changes from this operation were committed.",
  InsufficientCollateral:
    "There is insufficient recorded collateral for this action.",
  InvalidAmount: "Enter a positive amount within the supported limits.",
};
export function decode(message: unknown) {
  const text = message instanceof Error ? message.message : String(message);
  if (text.includes("SAC:") || text.includes("SAC simulation rejected:")) {
    const reason = text.match(/data:\s*"([^"]+)"/)?.[1];
    return `Simulation rejected by collateral SAC — ${reason ?? "Check issuer permissions, holder balance, and clawback eligibility."}`;
  }
  const match = text.match(/Error\(Contract,\s*#?(\d+)\)/);
  if (!match) return text;
  const name = names[Number(match[1])] ?? "ContractError";
  const stage = text.includes("Simulation rejected")
    ? "Simulation rejected — "
    : "";
  return `${stage}${name}: ${explanations[name] ?? "The contract rejected this operation."}`;
}
function unwrap(v: any) {
  if (v && typeof v.isOk === "function") {
    if (v.isOk()) return v.unwrap();
    throw new Error(pretty(v));
  }
  return v;
}
export async function connect(d: Deployment) {
  const r = await requestAccess();
  if (r.error || !r.address)
    throw new Error(r.error?.message ?? "Freighter connection was declined.");
  const network = await getNetworkDetails();
  if (network.error || network.networkPassphrase !== d.networkPassphrase)
    throw new Error("Switch Freighter to Stellar Testnet.");
  return r.address;
}
export async function read(
  d: Deployment,
  kind: Kind,
  method: string,
  args: object = {},
) {
  const server = new S.rpc.Server(d.rpcUrl),
    account = await server.getAccount(d.addresses.admin);
  const tx = new S.TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: d.networkPassphrase,
  })
    .addOperation(
      new S.Contract(d.contracts[kind]).call(
        method,
        ...specs[kind].funcArgsToScVals(method, args),
      ),
    )
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(sim)) throw new Error(decode(sim.error));
  if (!sim.result) throw new Error("RPC returned no result");
  return unwrap(specs[kind].funcResToNative(method, sim.result.retval));
}
export type TxResult = { hash: string; stage: "confirmed" };
export async function transact(
  d: Deployment,
  signer: string,
  expectedSigner: string,
  kind: Kind | "collateral",
  method: string,
  args: object = {},
  raw?: S.xdr.ScVal[],
): Promise<TxResult> {
  if (signer !== expectedSigner)
    throw new Error(
      `Connect the required signer ${expectedSigner}. The role selector does not change the wallet.`,
    );
  const network = await getNetworkDetails();
  if (network.error || network.networkPassphrase !== d.networkPassphrase)
    throw new Error("Freighter must use Stellar Testnet.");
  const server = new S.rpc.Server(d.rpcUrl),
    account = await server.getAccount(signer);
  const scArgs =
    kind === "collateral"
      ? (raw ?? [])
      : specs[kind].funcArgsToScVals(method, args);
  const tx = new S.TransactionBuilder(account, {
    fee: "10000",
    networkPassphrase: d.networkPassphrase,
  })
    .addOperation(new S.Contract(d.contracts[kind]).call(method, ...scArgs))
    .setTimeout(180)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(sim))
    throw new Error(
      `Simulation rejected — ${kind === "collateral" ? `SAC: ${sim.error}` : decode(sim.error)}`,
    );
  const built = assemble(tx, sim);
  const prepared = built.transaction;
  const signed = await signTransaction(prepared.toXDR(), {
    networkPassphrase: d.networkPassphrase,
    address: signer,
  });
  if (signed.error || !signed.signedTxXdr)
    throw new Error(signed.error?.message ?? "Signature declined");
  let signedTx = S.TransactionBuilder.fromXDR(
    signed.signedTxXdr,
    d.networkPassphrase,
  );
  if (built.feeBump) {
    const outer = bump(signedTx as S.Transaction, signer);
    const outerSigned = await signTransaction(outer.toXDR(), {
      networkPassphrase: d.networkPassphrase,
      address: signer,
    });
    if (outerSigned.error || !outerSigned.signedTxXdr)
      throw new Error(
        outerSigned.error?.message ?? "Fee-bump signature declined",
      );
    signedTx = S.TransactionBuilder.fromXDR(
      outerSigned.signedTxXdr,
      d.networkPassphrase,
    );
  }
  const sent = await server.sendTransaction(signedTx);
  if (sent.status === "ERROR")
    throw new Error(
      `Submission rejected: ${sent.errorResult?.toXDR("base64")}`,
    );
  for (let i = 0; i < 80; i++) {
    const result = await server.getTransaction(sent.hash);
    if (result.status === "SUCCESS")
      return { hash: sent.hash, stage: "confirmed" };
    if (result.status === "FAILED")
      throw new Error(`Submitted transaction failed: ${sent.hash}`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw new Error(
    `Confirmation pending: ${sent.hash}. Check the transaction before retrying.`,
  );
}
