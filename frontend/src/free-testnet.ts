import * as S from "@stellar/stellar-sdk";
import {
  requestAccess,
  getNetworkDetails,
  signTransaction,
} from "@stellar/freighter-api";
const expected = "GAKOUU3TK4VZQEOKAYCGLGXILNXS2TC43KC63CGFIZDJWPYBS2Y7KPTK";
const issuer = "GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56";
const amounts: Record<string, string> = {
  USDC: "1000.0000000",
  BLND: "5000.0000000",
  wETH: "0.5000000",
  wBTC: "0.0500000",
};
const rpc = new S.rpc.Server("https://soroban-testnet.stellar.org");
const out = document.querySelector("#result")!;
const show = (x: unknown) =>
  (out.textContent = typeof x === "string" ? x : JSON.stringify(x, null, 2));
const action = new URLSearchParams(location.search).get("action");
async function run() {
  if (action === "inventory") {
    const a = await (
      await fetch(`https://horizon-testnet.stellar.org/accounts/${expected}`)
    ).json();
    const providers: Record<string, string> = {
      GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56:
        "Blend test faucet",
      GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5:
        "Circle test USDC",
      GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO:
        "Circle test EURC",
      GC3CW7EDYRTWQ635VDIGY6S4ZUF5L6TQ7AA4MWS7LEQDBLUSZXV7UPS4:
        "Etherfuse sandbox",
    };
    show({
      wallet: expected,
      network: "Stellar testnet",
      scope: "Read-only onchain balances. No real financial backing.",
      assets: a.balances
        .filter(
          (b: any) => b.asset_type === "native" || providers[b.asset_issuer],
        )
        .map((b: any) => ({
          asset: b.asset_code ?? "XLM",
          balance: b.balance,
          provider:
            b.asset_type === "native"
              ? "Stellar testnet"
              : providers[b.asset_issuer],
          issuer: b.asset_issuer ?? null,
        })),
    });
    return;
  }
  if (!["blend", "eurc", "bonds"].includes(action ?? "")) return;
  const storageKey = `free-testnet:${expected}:${action}`;
  const pending = JSON.parse(localStorage.getItem(storageKey) ?? "null");
  if (pending?.hash && pending.stage !== "failed") {
    const state = await rpc.getTransaction(pending.hash);
    show({
      hash: pending.hash,
      status: state.status,
      message:
        state.status === "SUCCESS"
          ? "Confirmed existing claim. No new submission."
          : "Existing hash rechecked; unknown transactions are not resubmitted.",
    });
    return;
  }
  const wallet = await requestAccess();
  if (wallet.error || wallet.address !== expected)
    throw Error("Connect the configured demo account in Freighter");
  const net = await getNetworkDetails();
  if (
    net.error ||
    net.networkPassphrase !== S.Networks.TESTNET ||
    (await rpc.getNetwork()).passphrase !== S.Networks.TESTNET
  )
    throw Error("Stellar testnet required");
  let tx: S.Transaction;
  if (action === "blend") {
    const result = await fetch("/free-blend-envelope.json", {
      cache: "no-store",
    });
    if (!result.ok)
      throw Error("Run node scripts/prepare-free-testnet-assets.mjs first");
    const fixture = await result.json();
    if (fixture.wallet !== expected || fixture.network !== "testnet")
      throw Error("Unexpected prepared account");
    const parsed = S.TransactionBuilder.fromXDR(
      fixture.envelope,
      S.Networks.TESTNET,
    );
    if ("innerTransaction" in parsed) throw Error("Unexpected fee bump");
    tx = parsed;
    if (tx.source !== issuer || tx.operations.length !== 8)
      throw Error("Unexpected faucet source or operation count");
    Object.keys(amounts).forEach((code, i) => {
      const a: any = tx.operations[i * 2],
        b: any = tx.operations[i * 2 + 1];
      if (
        a.type !== "changeTrust" ||
        a.source !== expected ||
        a.line.code !== code ||
        a.line.issuer !== issuer ||
        b.type !== "payment" ||
        b.source !== issuer ||
        b.destination !== expected ||
        b.asset.code !== code ||
        b.asset.issuer !== issuer ||
        b.amount !== amounts[code]
      )
        throw Error("Faucet envelope contains unexpected operations");
    });
  } else if (action === "bonds") {
    const bondIssuer =
      "GC3CW7EDYRTWQ635VDIGY6S4ZUF5L6TQ7AA4MWS7LEQDBLUSZXV7UPS4";
    const issuerState = await (
      await fetch(`https://horizon-testnet.stellar.org/accounts/${bondIssuer}`)
    ).json();
    if (
      issuerState.home_domain !== "sand.etherfuse.com" ||
      issuerState.flags?.auth_required !== false
    )
      throw Error(
        "Sandbox issuer identity or holder authorization requirements changed",
      );
    const account = await (
      await fetch(`https://horizon-testnet.stellar.org/accounts/${expected}`)
    ).json();
    if (
      Number(
        account.balances?.find((b: any) => b.asset_type === "native")
          ?.balance ?? 0,
      ) < 10
    )
      throw Error("More free testnet XLM is needed");
    let builder = new S.TransactionBuilder(await rpc.getAccount(expected), {
      fee: "10000",
      networkPassphrase: S.Networks.TESTNET,
    });
    for (const code of ["CETES", "TESOURO"]) {
      const asset = new S.Asset(code, bondIssuer);
      if (
        !account.balances.some(
          (b: any) => b.asset_code === code && b.asset_issuer === bondIssuer,
        )
      )
        builder = builder.addOperation(S.Operation.changeTrust({ asset }));
      const query = new URLSearchParams({
        source_asset_type: "native",
        source_amount: "1",
        destination_assets: `${code}:${bondIssuer}`,
      });
      const response = await fetch(
        "https://horizon-testnet.stellar.org/paths/strict-send?" + query,
      );
      if (!response.ok) throw Error("Public testnet quote unavailable");
      const paths = (await response.json())._embedded.records.filter(
        (p: any) =>
          p.destination_asset_code === code &&
          p.destination_asset_issuer === bondIssuer &&
          p.source_asset_type === "native" &&
          p.source_amount === "1.0000000",
      );
      const units = (x: string) => BigInt(x.replace(".", ""));
      paths.sort((a: any, b: any) =>
        units(a.destination_amount) > units(b.destination_amount) ? -1 : 1,
      );
      const quote = paths[0];
      if (!quote) throw Error(`No public testnet liquidity for ${code}`);
      const minimum = (units(quote.destination_amount) * 98n) / 100n;
      if (minimum <= 0n) throw Error("Insufficient quoted amount");
      const destMin = `${minimum / 10000000n}.${String(minimum % 10000000n).padStart(7, "0")}`;
      const path = quote.path.map((a: any) =>
        a.asset_type === "native"
          ? S.Asset.native()
          : new S.Asset(a.asset_code, a.asset_issuer),
      );
      builder = builder.addOperation(
        S.Operation.pathPaymentStrictSend({
          sendAsset: S.Asset.native(),
          sendAmount: "1",
          destination: expected,
          destAsset: asset,
          destMin,
          path,
        }),
      );
    }
    tx = builder.setTimeout(180).build();
  } else {
    const eurcIssuer =
      "GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO";
    const account = await (
      await fetch(`https://horizon-testnet.stellar.org/accounts/${expected}`)
    ).json();
    if (
      account.balances?.some(
        (b: any) => b.asset_code === "EURC" && b.asset_issuer === eurcIssuer,
      )
    ) {
      show("Official Circle EURC testnet trustline already exists.");
      return;
    }
    tx = new S.TransactionBuilder(await rpc.getAccount(expected), {
      fee: "10000",
      networkPassphrase: S.Networks.TESTNET,
    })
      .addOperation(
        S.Operation.changeTrust({ asset: new S.Asset("EURC", eurcIssuer) }),
      )
      .setTimeout(180)
      .build();
  }
  show(
    "Requesting actual Freighter approval on Stellar testnet. No real assets are spent.",
  );
  const signed = await signTransaction(tx.toXDR(), {
    address: expected,
    networkPassphrase: S.Networks.TESTNET,
  });
  if (signed.error || !signed.signedTxXdr)
    throw Error(signed.error?.message ?? "Freighter signature declined");
  const final = S.TransactionBuilder.fromXDR(
    signed.signedTxXdr,
    S.Networks.TESTNET,
  );
  if (Array.from(final.hash()).join(",") !== Array.from(tx.hash()).join(","))
    throw Error("Signed transaction changed");
  const hash = Array.from(final.hash(), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  localStorage.setItem(storageKey, JSON.stringify({ hash, stage: "pending" }));
  show({ hash, status: "pending" });
  try {
    const sent = await rpc.sendTransaction(final);
    if (sent.status === "ERROR") {
      localStorage.setItem(
        storageKey,
        JSON.stringify({ hash, stage: "failed" }),
      );
      throw Error(
        "Faucet submission rejected; confirmed preflight error. Prepare a fresh envelope before retrying.",
      );
    }
  } catch (e) {
    show({
      hash,
      status: "pending or rejected",
      error: String(e),
      message: "Recheck before another submission.",
    });
    return;
  }
  for (let i = 0; i < 45; i++) {
    const result = await rpc.getTransaction(hash);
    if (result.status === "SUCCESS" || result.status === "FAILED") {
      localStorage.setItem(
        storageKey,
        JSON.stringify({
          hash,
          stage: result.status === "SUCCESS" ? "confirmed" : "failed",
        }),
      );
      show({
        hash,
        status: result.status,
        ledger: result.ledger,
        scope: "Actual Freighter signature; free testnet assets only",
      });
      return;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  show({
    hash,
    status: "pending",
    message: "Reopen this action to recheck; do not resubmit blindly.",
  });
}
run().catch((e) => show(String(e)));
