// Screenshot fixture: the real chain module with snapshot() replaced by populated data.
// Selected by ?state=… in the page URL. Only vite.screenshots.config.ts resolves this file.
export * from "../src/treasury-chain";
import type { Manifest } from "../src/treasury-chain";
const u = (n: number) => BigInt(Math.round(n * 1e7));
export async function snapshot(m: Manifest) {
  const state = new URLSearchParams(location.search).get("state") ?? "";
  const stress = state === "stress";
  const t = Math.floor(Date.now() / 1000) - 140;
  const price = (p: number) => ({ price: u(p), timestamp: BigInt(t) });
  const apr = 99998;
  const rows = [
    {
      key: "collateral",
      id: m.contracts.collateral,
      wallet: u(995.72),
      col: u(8000),
      debt: 0n,
      cash: u(18250),
      apr: 0,
      price: price(1.0412318),
      indicativeAvailable: null,
      indicativeWithdrawable: stress ? 0n : u(2140.5531),
    },
    {
      key: "usd",
      id: m.contracts.usd,
      wallet: u(312.4),
      col: 0n,
      debt: stress ? u(5180.7712345) : u(2350.4231874),
      cash: u(10000),
      apr,
      price: price(0.9999124),
      indicativeAvailable: stress ? 0n : u(4180),
      indicativeWithdrawable: null,
    },
    {
      key: "usdt",
      id: m.contracts.usdt,
      wallet: 0n,
      col: 0n,
      debt: 0n,
      cash: u(10000),
      apr,
      price: price(1.0001),
      indicativeAvailable: stress ? 0n : u(4176.2),
      indicativeWithdrawable: null,
    },
  ];
  return {
    rows,
    health: stress ? u(1.04) : u(1.62),
    oracleUsable: true,
    liquidatable: stress,
    oracleDecimals: 7,
    custodyAuthorization: [true, true, true],
    positions: { collateral: { [m.contracts.collateral]: "8000000000" } },
    config: { paused: false },
    pool: { status: 0 },
    ledger: 5390440,
    at: new Date().toISOString(),
    auction: stress
      ? {
          block: 5390311,
          bid: { [m.contracts.usd]: "51807712345" },
          lot: { [m.contracts.collateral]: "41200000000" },
        }
      : null,
    auctionError: null,
  };
}
