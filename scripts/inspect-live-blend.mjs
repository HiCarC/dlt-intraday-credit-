// Read-only route discovery. No keys, signing, submission, purchases or mainnet activation.
import * as S from "@stellar/stellar-sdk";
import { writeFileSync, readFileSync } from "node:fs";
const rpcUrl = "https://soroban-rpc.mainnet.stellar.gateway.fm";
const rpc = new S.rpc.Server(rpcUrl);
const network = await rpc.getNetwork();
if (network.passphrase !== S.Networks.PUBLIC)
  throw Error("Mainnet RPC mismatch");
const source = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const wallet = "GAKOUU3TK4VZQEOKAYCGLGXILNXS2TC43KC63CGFIZDJWPYBS2Y7KPTK";
const oracleSpec = new S.contract.Spec(
  JSON.parse(readFileSync("frontend/src/generated/blendFixture-spec.json")),
);
const urls = {
  blend:
    "https://raw.githubusercontent.com/blend-capital/blend-utils/main/mainnet.contracts.json",
  etherfuse:
    "https://raw.githubusercontent.com/etherfuse/etherfuse-blend-pool-utils/main/mainnet.contracts.json",
  deployments: "https://docs.blend.capital/mainnet-deployments",
  usdc: "https://developers.circle.com/stablecoins/usdc-contract-addresses",
  usdt0: "https://docs.usdt0.to/technical-documentation/deployments",
};
async function getJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw Error(`HTTP ${r.status} reading ${url}`);
  return r.json();
}
async function read(id, method, args = []) {
  const tx = new S.TransactionBuilder(new S.Account(source, "0"), {
    fee: "100",
    networkPassphrase: S.Networks.PUBLIC,
  })
    .addOperation(new S.Contract(id).call(method, ...args))
    .setTimeout(60)
    .build();
  const result = await rpc.simulateTransaction(tx);
  if (result.error || S.rpc.Api.isSimulationRestore(result) || !result.result)
    throw Error(result.error ?? "Read needs restoration or has no result");
  return S.scValToNative(result.result.retval);
}
async function observed(fn) {
  try {
    return { available: true, value: await fn() };
  } catch (e) {
    return { available: false, error: String(e.message).slice(0, 1200) };
  }
}
const [blend, etherfuse] = await Promise.all([
  getJSON(urls.blend),
  getJSON(urls.etherfuse),
]);
const latestBackstop =
  "CCS4AZ5ORM6VLLPJTJUFRNXWBMHOO3L5WHHRPL2ZMILE35ZDMQFHOQMJ";
const rewardZone = await read(latestBackstop, "reward_zone");
if (!Array.isArray(rewardZone) || rewardZone.length > 12)
  throw Error("Unexpected reward-zone response");
const targets = {
  FixedV2: blend.ids.FixedV2,
  YieldBloxV2: blend.ids.YieldBloxV2,
  Etherfuse: etherfuse.ids.Etherfuse,
  ...Object.fromEntries(
    rewardZone.map((id, i) => [`CurrentRewardZone${i + 1}`, id]),
  ),
};
const USDC = blend.ids.USDC,
  USDT0 = "CBSJZEIO5C7KC2SF3MKSNXXJSW5G3VTNBX4ATMKUI3B2MR4JKM4R26YF",
  USTRY = etherfuse.ids.USTRY;
const ledger = await rpc.getLatestLedger();
const pools = [];
for (const [label, id] of Object.entries(targets)) {
  const item = { label, id };
  try {
    const [config, reserves, instance] = await Promise.all([
      read(id, "get_config"),
      read(id, "get_reserve_list"),
      rpc.getContractInstance(id),
    ]);
    Object.assign(item, {
      config,
      reserves,
      codeHash: instance.executable.value.toString(),
      hasUSDC: reserves.includes(USDC),
      hasUSDT0: reserves.includes(USDT0),
      hasUSTRY: reserves.includes(USTRY),
      borrowingEnabled: [0, 1].includes(config.status),
    });
    item.oracleDecimals = await observed(() => read(config.oracle, "decimals"));
    item.assets = [];
    for (const asset of reserves) {
      const [name, price, reserve] = await Promise.all([
        observed(() => read(asset, "name")),
        observed(() =>
          read(
            config.oracle,
            "lastprice",
            oracleSpec.funcArgsToScVals("lastprice", {
              asset: { tag: "Stellar", values: [asset] },
            }),
          ),
        ),
        observed(() =>
          read(id, "get_reserve", [
            S.nativeToScVal(asset, { type: "address" }),
          ]),
        ),
      ]);
      item.assets.push({ id: asset, name, price, reserve });
    }
    item.requiredAssetSetPresent =
      item.hasUSDC && item.hasUSDT0 && item.hasUSTRY;
  } catch (e) {
    item.available = false;
    item.error = String(e.message).slice(0, 1200);
  }
  pools.push(item);
}
const walletState = { address: wallet };
for (const [label, url] of [
  ["testnet", "https://horizon-testnet.stellar.org"],
  ["mainnet", "https://horizon.stellar.org"],
]) {
  const r = await fetch(`${url}/accounts/${wallet}`);
  walletState[label] = { httpStatus: r.status };
  if (r.ok) {
    const account = await r.json();
    walletState[label].circleUSDC = account.balances
      .filter(
        (b) =>
          b.asset_code === "USDC" &&
          b.asset_issuer ===
            (label === "testnet"
              ? "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"
              : source),
      )
      .map((b) => ({ balance: b.balance, issuer: b.asset_issuer }));
  }
}
const result = {
  at: new Date().toISOString(),
  scope:
    "Read-only mainnet pool/oracle observations; no transaction sent and no active demo configuration changed",
  rpcUrl,
  network: network.passphrase,
  ledger: { sequence: ledger.sequence, closeTime: ledger.closeTime },
  sources: urls,
  latestBackstop,
  rewardZone,
  assets: { USDC, USDT0, USTRY },
  pools,
  walletState,
  fullyMatchingObservedRoutes: pools
    .filter((p) => p.borrowingEnabled && p.requiredAssetSetPresent)
    .map((p) => p.id),
  limits: [
    "Reward-zone and named-pool sample is not an exhaustive list of all permissionlessly created Blend pools",
    "Pool listing and live oracle reads do not prove issuer permission, custody eligibility or safe pricing",
    "Official Stellar testnet USDT0 deployment/faucet has not been verified",
    "Real bond holdings, issuer permissions and funded mainnet Freighter accounts are not established",
  ],
};
writeFileSync(
  "evidence/blend-live-routes.json",
  JSON.stringify(result, (_, v) => (typeof v === "bigint" ? String(v) : v), 2) +
    "\n",
);
console.log(
  JSON.stringify(
    {
      pools: pools.map((p) => ({
        label: p.label,
        id: p.id,
        status: p.config?.status,
        hasUSDC: p.hasUSDC,
        hasUSDT0: p.hasUSDT0,
        hasUSTRY: p.hasUSTRY,
        error: p.error,
      })),
      fullyMatchingObservedRoutes: result.fullyMatchingObservedRoutes,
      walletState,
    },
    null,
    2,
  ),
);
