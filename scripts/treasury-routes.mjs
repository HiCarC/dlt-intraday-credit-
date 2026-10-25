// Read-only mainnet discovery. A reserve listing never grants production admission.
import * as S from "@stellar/stellar-sdk";
import { readFileSync, writeFileSync } from "node:fs";
import { save } from "./network.mjs";
import { indicativeApr } from "../lib/blend-view.mjs";
const issuerCache = new Map();
const expectedPoolHash = JSON.parse(
  readFileSync("vendor/blend/provenance.json"),
).sha256;
const spec = S.contract.Spec.fromWasm(readFileSync("vendor/blend/pool.wasm"));
const pools = {
  FixedV2: "CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD",
  YieldBloxV2: "CCCCIQSDILITHMM7PBSLVDT5MISSY7R26MNZXCX4H7J5JQ5FPIYOGYFS",
  Etherfuse: "CDMAVJPFXPADND3YRL4BSM3AKZWCTFMX27GLLXCML3PD62HEQS5FPVAI",
};
const assets = {
  USDC: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
  USDT0: "CBSJZEIO5C7KC2SF3MKSNXXJSW5G3VTNBX4ATMKUI3B2MR4JKM4R26YF",
  USTRY: "CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR",
  CETES: "CAL6ER2TI6CTRAY6BFXWNWA7WTYXUXTQCHUBCIBU5O6KM3HJFG6Z6VXV",
};
const urls = [
  process.env.MAINNET_RPC,
  "https://soroban-rpc.mainnet.stellar.gateway.fm",
  "https://mainnet.sorobanrpc.com",
].filter(Boolean);
let server,
  url,
  ledger,
  errors = [];
for (const candidate of urls) {
  try {
    const s = new S.rpc.Server(candidate, { timeout: 15000 });
    ledger = await s.getLatestLedger();
    server = s;
    url = candidate;
    break;
  } catch (e) {
    errors.push({ url: candidate, error: e.message });
  }
}
const json = (x) =>
  JSON.parse(
    JSON.stringify(x, (_, v) =>
      typeof v === "bigint"
        ? v.toString()
        : v instanceof Map
          ? Object.fromEntries(v)
          : v,
    ),
  );
const source = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
async function read(id, method, args = {}, abi = spec) {
  const tx = new S.TransactionBuilder(new S.Account(source, "0"), {
    networkPassphrase: S.Networks.PUBLIC,
    fee: "100",
  })
    .addOperation(
      new S.Contract(id).call(method, ...abi.funcArgsToScVals(method, args)),
    )
    .setTimeout(60)
    .build();
  const r = await server.simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(r)) throw new Error(r.error);
  let v = abi.funcResToNative(method, r.result.retval);
  if (v?.isOk) {
    if (!v.isOk()) throw new Error("Contract rejected");
    v = v.unwrap();
  }
  return v;
}
async function raw(id, method, args = []) {
  const tx = new S.TransactionBuilder(new S.Account(source, "0"), {
    networkPassphrase: S.Networks.PUBLIC,
    fee: "100",
  })
    .addOperation(new S.Contract(id).call(method, ...args))
    .setTimeout(60)
    .build();
  const r = await server.simulateTransaction(tx);
  if (S.rpc.Api.isSimulationError(r)) throw new Error(r.error);
  return S.scValToNative(r.result.retval);
}
const report = {
  at: new Date().toISOString(),
  network: "mainnet",
  readOnly: true,
  rpc: url ?? null,
  ledger: ledger
    ? { sequence: ledger.sequence, protocolVersion: ledger.protocolVersion }
    : null,
  discoverySources: [
    "https://github.com/etherfuse/etherfuse-blend-pool-utils/blob/main/mainnet.contracts.json",
    "https://developers.stellar.org/launch/usdt0",
  ],
  formalEligibilitySource:
    "https://www.frbdiscountwindow.org/pages/collateral/collateral_eligibility",
  admission:
    "BLOCKED — no documented formal Fed eligibility, custody acceptance or issuer liquidation agreement",
  assets,
  pools: [],
  rpcErrors: errors,
};
if (server)
  for (const [name, address] of Object.entries(pools)) {
    const p = { name, address, productionEnabled: false };
    try {
      p.config = json(await read(address, "get_config"));
      p.admin = await read(address, "get_admin");
      p.reserves = await read(address, "get_reserve_list");
      p.details = [];
      const instance = await server.getContractData(
        address,
        S.xdr.ScVal.scvLedgerKeyContractInstance(),
        S.rpc.Durability.Persistent,
      );
      p.wasmHash =
        instance.val.contractData.val.instance.executable.wasmHash.toString(
          "hex",
        );
      p.version =
        p.wasmHash === expectedPoolHash
          ? "Blend V2 official pinned release"
          : "Unverified deployed code";
      for (const asset of p.reserves) {
        try {
          const reserve = await read(address, "get_reserve", { asset });
          const cash = await raw(asset, "balance", [
            S.nativeToScVal(address, { type: "address" }),
          ]);
          const identity = await raw(asset, "name");
          let issuerEvidence = null;
          const issuer = identity.split(":")[1];
          if (issuer) {
            if (!issuerCache.has(issuer)) {
              const r = await fetch(
                `https://horizon.stellar.org/accounts/${issuer}`,
                { signal: AbortSignal.timeout(15000) },
              );
              if (r.ok) {
                const a = await r.json();
                issuerCache.set(issuer, {
                  issuer,
                  flags: a.flags,
                  homeDomain: a.home_domain ?? null,
                  source: `https://horizon.stellar.org/accounts/${issuer}`,
                });
              } else issuerCache.set(issuer, { issuer, status: "unavailable" });
            }
            issuerEvidence = issuerCache.get(issuer);
          }
          let poolAuthorized = null;
          try {
            poolAuthorized = await raw(asset, "authorized", [
              S.nativeToScVal(address, { type: "address" }),
            ]);
          } catch {}
          p.details.push({
            asset,
            issuerEvidence,
            poolAuthorizedTechnicalOnly: poolAuthorized,
            indicativeBorrowAprScaled7:
              p.wasmHash === expectedPoolHash
                ? indicativeApr(reserve).toString()
                : null,
            identity,
            reserve: json(reserve),
            availableUnderlying: cash.toString(),
          });
        } catch (e) {
          p.details.push({ asset, error: e.message });
        }
      }
      p.requestedDebtRoutes = Object.fromEntries(
        ["USDC", "USDT0"].map((k) => [
          k,
          {
            asset: assets[k],
            reserveListed: p.reserves.includes(assets[k]),
            production: "blocked",
          },
        ]),
      );
      const storage = instance.val.contractData.val.instance.storage ?? [];
      p.backstop =
        storage
          .map((x) => [S.scValToNative(x.key), S.scValToNative(x.val)])
          .find((x) => x[0] === "Backstop")?.[1] ?? "unverified";
      if (p.backstop !== "unverified") {
        try {
          p.backstopData = json(
            await raw(p.backstop, "pool_data", [
              S.nativeToScVal(address, { type: "address" }),
            ]),
          );
        } catch (e) {
          p.backstopReadError = e.message;
        }
      }
      p.oraclePolicy =
        p.wasmHash === expectedPoolHash
          ? "Pool bytecode matches the pinned V2 release: positive lastprice, max age 24h. Provider identity, future timestamps, feed suitability and TWAP behavior require separate review."
          : "Deployed pool code differs from pinned release; oracle policy is unverified.";
      try {
        p.oracleDecimals = await raw(p.config.oracle, "decimals");
        p.oraclePrices = [];
        for (const asset of p.reserves) {
          try {
            p.oraclePrices.push({
              asset,
              price: json(
                await raw(p.config.oracle, "lastprice", [
                  S.xdr.ScVal.scvVec([
                    S.nativeToScVal("Stellar", { type: "symbol" }),
                    S.nativeToScVal(asset, { type: "address" }),
                  ]),
                ]),
              ),
            });
          } catch (e) {
            p.oraclePrices.push({ asset, error: e.message });
          }
        }
      } catch (e) {
        p.oracleError = e.message;
      }
      p.collateralRoutes = ["USTRY"].flatMap((c) =>
        ["USDC", "USDT0"].map((d) => {
          const reserve = p.details.find((x) => x.asset === assets[c]);
          return {
            collateral: c,
            collateralAsset: assets[c],
            debt: d,
            debtAsset: assets[d],
            reserveListed: !!reserve,
            collateralFactor: reserve?.reserve?.config?.c_factor ?? null,
            debtReserveListed: p.reserves.includes(assets[d]),
            poolStatus: p.config.status,
            productionEnabled: false,
            blockers: [
              ...(!reserve
                ? ["collateral reserve absent"]
                : reserve.reserve?.config?.c_factor === 0
                  ? ["zero collateral factor"]
                  : []),
              ...(!p.reserves.includes(assets[d])
                ? ["debt reserve absent"]
                : []),
              ...(![0, 1].includes(p.config.status) ? ["pool not active"] : []),
              "formal Fed eligibility unverified",
              "legal rights and custody acceptance unverified",
              "issuer transfer/redemption and liquidation exit unverified",
            ],
          };
        }),
      );
    } catch (e) {
      p.error = e.message;
    }
    report.pools.push(p);
  }
save("evidence/treasury-mainnet-discovery.json", report);
const matrixPath = "docs/treasury-route-matrix.md";
const old = readFileSync(matrixPath, "utf8"),
  suffix = old.slice(old.indexOf("## Admission work"));
let md = `# Treasury collateral route admission

Read-only observation: **${report.at}**, mainnet ledger ${report.ledger?.sequence ?? "unavailable"}. Values are a snapshot, not a liquidity promise. **Both production routes remain blocked.**

| Candidate route / pool | Collateral factor | Debt reserve | Pool status | Blockers |
|---|---|---|---|---|
`;
for (const p of report.pools)
  for (const r of p.collateralRoutes ?? [])
    md += `| ${r.collateral} → ${r.debt} / ${p.name} | ${r.collateralFactor === null ? "Unavailable" : r.collateralFactor / 100000 + "%"} | ${r.debtReserveListed ? "Listed" : "Absent"} | ${r.poolStatus} | ${r.blockers.join("; ")} |
`;
md += `
Pool status: 0/1 active, 2/3 on ice, 4/5 frozen, 6 setup. No compatible funded production route has been admitted.

## Exact identities and evidence

`;
for (const [k, id] of Object.entries(assets))
  md += `- ${k}: \`${id}\`
`;
for (const p of report.pools)
  md += `- ${p.name}: \`${p.address}\`; WASM \`${p.wasmHash ?? "unavailable"}\`; oracle \`${p.config?.oracle ?? "unavailable"}\`; backstop \`${p.backstop ?? "unavailable"}\`.
`;
md += `
The [raw discovery](../evidence/treasury-mainnet-discovery.json) includes code/issuer identities, issuer flags, observed technical pool authorization, cash, reserve indices/rate curves/indicative APR, factors/caps/status, oracle observations and backstop data where reads succeed. Technical authorization does not establish legal custody or liquidation rights. Missing reads remain unverified. USDT0 was absent from the three inspected reserve lists; this is not an exhaustive market inventory.

USTRY is only a research candidate, not an admitted Fed-eligible security. Exact legal rights, custody/segregation, pledge priority, transfer restrictions, redemption terms and Reserve Bank acceptance remain unverified. CETES/EUR/FX workflows are outside the first release.

`;
const observed = report.pools
  .flatMap((p) => p.details ?? [])
  .find((d) => d.asset === assets.USTRY && d.issuerEvidence?.flags);
if (observed)
  md += `Observed USTRY issuer flags: auth_required=${observed.issuerEvidence.flags.auth_required}, auth_revocable=${observed.issuerEvidence.flags.auth_revocable}, auth_clawback_enabled=${observed.issuerEvidence.flags.auth_clawback_enabled}. Default receivability does not remove native freeze/clawback powers or establish legal exit rights.\n\n`;
writeFileSync(matrixPath, md + suffix);
console.log(
  JSON.stringify(
    {
      at: report.at,
      rpc: report.rpc,
      pools: report.pools.map((p) => ({
        name: p.name,
        address: p.address,
        reserves: p.reserves?.length,
        error: p.error,
        requestedDebtRoutes: p.requestedDebtRoutes,
      })),
      production: "blocked",
    },
    null,
    2,
  ),
);
