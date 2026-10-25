import {
  rpc,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
// Protocol 23+ permits a fee-bump envelope to cover an inner transaction whose
// resource fee exceeds uint32. Keep the full RPC resource budget; do not cap it.
export function assemble(tx, simulation) {
  const resourceFee = BigInt(simulation.minResourceFee);
  if (resourceFee + BigInt(tx.fee) <= 4_294_967_295n)
    return {
      transaction: rpc.assembleTransaction(tx, simulation).build(),
      feeBump: false,
    };
  const data = simulation.transactionData.build();
  const temporaryData = new SorobanDataBuilder(data)
    .setResourceFee("0")
    .build();
  const inner = rpc
    .assembleTransaction(tx, simulation)
    .setSorobanData(temporaryData)
    .build();
  const envelope = inner.toEnvelope();
  if (envelope.type !== "envelopeTypeTx")
    throw new Error("Expected v1 envelope");
  const body = new xdr.Transaction({
    ...envelope.value.tx,
    ext: xdr.TransactionExt.sorobanData(data),
  });
  const v1 = new xdr.TransactionV1Envelope({ tx: body, signatures: [] });
  return {
    transaction: new Transaction(
      xdr.TransactionEnvelope.envelopeTypeTx(v1),
      tx.networkPassphrase,
    ),
    feeBump: true,
  };
}
export function bump(signedInner, feeSource) {
  return TransactionBuilder.buildFeeBumpTransaction(
    feeSource,
    "10000",
    signedInner,
    signedInner.networkPassphrase,
  );
}
