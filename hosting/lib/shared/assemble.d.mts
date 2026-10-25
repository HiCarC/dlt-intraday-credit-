import { rpc, Transaction, FeeBumpTransaction } from "@stellar/stellar-sdk";
export function assemble(
  tx: Transaction,
  simulation: rpc.Api.SimulateTransactionSuccessResponse,
): { transaction: Transaction; feeBump: boolean };
export function bump(
  signedInner: Transaction,
  feeSource: string,
): FeeBumpTransaction;
