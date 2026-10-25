// Official Blend faucet preparation only. The user's actual Freighter signs.
import * as S from "@stellar/stellar-sdk";
import { writeFileSync } from "node:fs";
const wallet = "GAKOUU3TK4VZQEOKAYCGLGXILNXS2TC43KC63CGFIZDJWPYBS2Y7KPTK";
const issuer = "GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56";
const url =
  "https://ewqw4hx7oa.execute-api.us-east-1.amazonaws.com/getAssets?userId=" +
  wallet;
const r = await fetch(url);
if (!r.ok) throw Error(`Official faucet HTTP ${r.status}`);
const envelope = await r.json();
const tx = S.TransactionBuilder.fromXDR(envelope, S.Networks.TESTNET);
if (tx.innerTransaction || tx.source !== issuer || tx.operations.length !== 8)
  throw Error("Unexpected faucet envelope");
const amounts = {
  USDC: "1000.0000000",
  BLND: "5000.0000000",
  wETH: "0.5000000",
  wBTC: "0.0500000",
};
for (const [i, code] of Object.keys(amounts).entries()) {
  const trust = tx.operations[i * 2],
    pay = tx.operations[i * 2 + 1];
  if (
    trust.type !== "changeTrust" ||
    trust.source !== wallet ||
    trust.line.code !== code ||
    trust.line.issuer !== issuer ||
    pay.type !== "payment" ||
    pay.source !== issuer ||
    pay.destination !== wallet ||
    pay.asset.code !== code ||
    pay.asset.issuer !== issuer ||
    pay.amount !== amounts[code]
  )
    throw Error("Unexpected faucet operations");
}
writeFileSync(
  "frontend/public/free-blend-envelope.json",
  JSON.stringify({
    at: new Date().toISOString(),
    network: "testnet",
    wallet,
    issuer,
    envelope,
    amounts,
  }) + "\n",
);
console.log(
  "Prepared official free testnet assets for native Freighter:",
  amounts,
);
