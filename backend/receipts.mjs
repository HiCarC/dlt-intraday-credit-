import * as S from "@stellar/stellar-sdk";
import { readFileSync } from "node:fs";
const spec = new S.contract.Spec(
  JSON.parse(readFileSync("frontend/src/generated/treasury-spec.json", "utf8")),
);
export function paymentArgs(p) {
  return {
    ...p,
    amount: BigInt(p.amount),
    expires: BigInt(p.expires),
    invoice: Buffer.from(p.invoice, "hex"),
    nonce: Buffer.from(p.nonce, "hex"),
    network: Buffer.from(p.network, "hex"),
  };
}
export function verifyPaymentEnvelope(
  manifest,
  payment,
  envelope,
  method = "pay",
) {
  let tx = S.TransactionBuilder.fromXDR(
    typeof envelope === "string" ? envelope : envelope.toXDR("base64"),
    manifest.networkPassphrase,
  );
  if (tx instanceof S.FeeBumpTransaction) tx = tx.innerTransaction;
  const op = new S.Contract(manifest.contracts.controller).call(
    method,
    ...spec.funcArgsToScVals(
      method,
      method === "revoke_payment"
        ? { invoice: Buffer.from(payment.invoice, "hex") }
        : { payment: paymentArgs(payment) },
    ),
  );
  const expected = new S.TransactionBuilder(
    new S.Account(manifest.business, "0"),
    { fee: "100", networkPassphrase: manifest.networkPassphrase },
  )
    .addOperation(op)
    .setTimeout(60)
    .build();
  return (
    tx.operations.length === 1 &&
    tx.operations[0].type === "invokeHostFunction" &&
    tx.operations[0].func.toXDR("base64") ===
      expected.operations[0].func.toXDR("base64")
  );
}
export async function reconcileReceipt(
  manifest,
  payment,
  hash,
  rpc = new S.rpc.Server(manifest.rpcUrl),
  method = "pay",
) {
  const result = await rpc.getTransaction(hash);
  if (result.status === "NOT_FOUND" || result.status === "PENDING")
    return { status: "pending", hash };
  // A successful unrelated hash must never mark this bill as paid.
  if (!verifyPaymentEnvelope(manifest, payment, result.envelopeXdr, method))
    throw new Error(
      "Transaction does not contain the exact approved controller payment",
    );
  return {
    status: result.status === "SUCCESS" ? "confirmed" : "failed",
    hash,
    ledger: result.ledger,
  };
}
