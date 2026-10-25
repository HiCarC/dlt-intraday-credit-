import { waitForConfirmation } from "../../lib/confirmation.mjs";
import { assemble, bump } from "../../lib/assemble.mjs";
import * as S from "@stellar/stellar-sdk";
import {
  requestAccess,
  getNetworkDetails,
  signTransaction,
} from "@stellar/freighter-api";
import creditSpec from "./generated/credit-spec.json";
import oracleSpec from "./generated/oracle-spec.json";
import {
  validateDeployment,
  assertRpcNetwork,
} from "../../lib/network-config.mjs";
export type Deployment = {
  interfaceVersion: string;
  network: "testnet" | "mainnet";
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
import { creditErrors } from "../../lib/credit-errors.mjs";
export const names = creditErrors;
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
  Paused: "The credit line is paused. Repayment remains available.",
  PositionImpaired:
    "This position is permanently impaired. Collateral operations and new borrowing remain blocked; repayment stays available.",
  InvoiceAlreadyUsed:
    "This invoice reference has already funded a supplier payment.",
  LtvExceeded:
    "The requested action would exceed the maximum loan-to-value ratio.",
  InsufficientLiquidity:
    "The vault does not have enough Mock USD for this payment.",
  InsufficientDebt:
    "The repayment amount exceeds the outstanding debt, or no debt exists.",
  UnauthorizedLiquidator: "The protocol has not approved this liquidator.",
  NotLiquidatable: "The position does not meet the liquidation condition.",
  IssuerUnauthorized:
    "The collateral issuer has not authorized the required holder or vault.",
  CollateralShortfall:
    "Actual vault collateral is below the recorded amount. Admin reconciliation is required.",
  OracleUnavailable: "The oracle observation could not be read.",
  NavStale: "The latest NAV observation is too old.",
  InvalidNav: "The latest NAV has an invalid price or decimal precision.",
  NavDeviation: "The latest NAV exceeds the permitted deviation band.",
  NavFuture: "The latest NAV timestamp is in the future.",
  NavUnaccepted:
    "The admin must accept the latest valid NAV before valuation can resume.",
  NavRegressed: "The latest NAV predates the accepted observation.",
  OraclePaused: "The NAV oracle is paused.",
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
    return `Simulation rejected by collateral SAC — ${reason ?? "Check issuer permissions, holder balance, and clawback eligibility."}\n${text}`;
  }
  const match = text.match(/Error\(Contract,\s*#?(\d+)\)/);
  if (!match) return text;
  const code = Number(match[1]);
  if (code < 100) return `SAC/host contract error #${code}: ${text}`;
  const name = names[code] ?? "ContractError";
  const stage = text.includes("Simulation rejected")
    ? "Simulation rejected — "
    : "";
  return `${stage}${name}: ${explanations[name] ?? "The contract rejected this operation."}\n${text}`;
}
function unwrap(v: any) {
  if (v && typeof v.isOk === "function") {
    if (v.isOk()) return v.unwrap();
    throw new Error(pretty(v));
  }
  return v;
}
export async function connect(d: Deployment) {
  validateDeployment(d);
  await assertRpcNetwork(new S.rpc.Server(d.rpcUrl), d);
  const r = await requestAccess();
  if (r.error || !r.address)
    throw new Error(r.error?.message ?? "Freighter connection was declined.");
  const network = await getNetworkDetails();
  if (network.error || network.networkPassphrase !== d.networkPassphrase)
    throw new Error(`Switch Freighter to Stellar ${d.network}.`);
  return r.address;
}
export async function read(
  d: Deployment,
  kind: Kind,
  method: string,
  args: object = {},
): Promise<any> {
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
  if (S.rpc.Api.isSimulationRestore(sim))
    throw new Error(
      "Restoration required. Use the signed CLI restoration command before retrying.",
    );
  const value = unwrap(specs[kind].funcResToNative(method, sim.result.retval));
  // Presentation adapter; the generated ABI retains final-2 wire names.
  if (method === "nav_status") return { ...value, error: value.issue };
  if (method === "custody_status")
    return {
      ...value,
      recorded: value.recorded_collateral,
      actual: value.actual_collateral,
      authorized: value.vault_authorized,
      shortfall:
        typeof value.actual_collateral === "bigint"
          ? value.recorded_collateral > value.actual_collateral
            ? value.recorded_collateral - value.actual_collateral
            : 0n
          : undefined,
      error: value.issue === 114 ? "Custody read unavailable" : undefined,
    };
  if (method === "config")
    return { ...value, paused: await read(d, "credit", "is_paused") };
  return value;
}
export type TxResult = {
  hash: string;
  stage: "confirmed" | "pending" | "failed";
};
export async function transactionStatus(
  d: Deployment,
  hash: string,
): Promise<TxResult> {
  const result = await new S.rpc.Server(d.rpcUrl).getTransaction(hash);
  return {
    hash,
    stage:
      result.status === "SUCCESS"
        ? "confirmed"
        : result.status === "FAILED"
          ? "failed"
          : "pending",
  };
}
export async function debtLiquidity(d: Deployment): Promise<bigint> {
  const server = new S.rpc.Server(d.rpcUrl);
  const account = await server.getAccount(d.addresses.admin);
  const tx = new S.TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: d.networkPassphrase,
  })
    .addOperation(
      new S.Contract(d.contracts.debt).call(
        "balance",
        S.nativeToScVal(d.contracts.credit, { type: "address" }),
      ),
    )
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(sim) || !sim.result)
    throw new Error("Vault liquidity unavailable");
  return S.scValToNative(sim.result.retval);
}
export async function transact(
  d: Deployment,
  signer: string,
  expectedSigner: string,
  kind: Kind | "collateral",
  method: string,
  args: object = {},
  raw?: S.xdr.ScVal[],
  onSubmitted?: (hash: string) => void,
): Promise<TxResult> {
  validateDeployment(d);
  await assertRpcNetwork(new S.rpc.Server(d.rpcUrl), d);
  if (signer !== expectedSigner)
    throw new Error(
      `Connect the required signer ${expectedSigner}. The role selector does not change the wallet.`,
    );
  const network = await getNetworkDetails();
  if (network.error || network.networkPassphrase !== d.networkPassphrase)
    throw new Error(`Freighter must use Stellar ${d.network}.`);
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
  if (S.rpc.Api.isSimulationRestore(sim))
    throw new Error(
      "Restoration required. Restore archived state through the signed CLI before retrying this payment.",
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
  const hash = Array.from(signedTx.hash(), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  let sent;
  try {
    sent = await server.sendTransaction(signedTx);
  } catch {
    onSubmitted?.(hash);
    return { hash, stage: "pending" };
  }
  if (sent.status === "ERROR")
    throw new Error(
      `Submission rejected: ${sent.errorResult?.toXDR("base64")}`,
    );
  onSubmitted?.(hash);
  return waitForConfirmation(
    hash,
    (hash) => transactionStatus(d, hash),
    () => new Promise((resolve) => setTimeout(resolve, 1500)),
  );
}

export async function ledgerTimestamp(d: Deployment) {
  const latest = await new S.rpc.Server(d.rpcUrl).getLatestLedger();
  if (!latest.closeTime)
    throw new Error("Latest closed ledger timestamp unavailable");
  return BigInt(latest.closeTime);
}

export async function readScenarioResults(active: Deployment): Promise<any[]> {
  if (active.network !== "testnet") return [];
  try {
    const response = await fetch("/scenarios-final2.json", {
      cache: "no-store",
    });
    if (!response.ok)
      throw new Error("Run the final-2 scenarios to publish result fixtures.");
    const manifest = await response.json();
    if (!Array.isArray(manifest.fixtures) || manifest.fixtures.length === 0)
      throw new Error("No final-2 result fixtures have been published");
    if (manifest.interfaceVersion !== "final-2")
      throw new Error("Result fixture ABI mismatch");
    return Promise.all(
      manifest.fixtures.map(
        async ({
          scenario,
          deployment,
        }: {
          scenario: string;
          deployment: Deployment;
        }) => {
          try {
            if (deployment.networkPassphrase !== S.Networks.TESTNET)
              throw new Error("Only testnet result fixtures are supported");
            const [position, custody] = await Promise.all([
              read(deployment, "credit", "position", {
                borrower: deployment.addresses.borrower,
              }),
              read(deployment, "credit", "custody_status"),
            ]);
            return {
              scenario,
              contract: deployment.contracts.credit,
              position,
              custody,
            };
          } catch (error) {
            return {
              scenario,
              contract: deployment.contracts.credit,
              error: decode(error),
            };
          }
        },
      ),
    );
  } catch (error) {
    return [{ scenario: "Results unavailable", error: decode(error) }];
  }
}
