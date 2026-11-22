// Oracle upkeep for the live demo (testnet).
//  - TBILL (collateral): the pledged real US Treasury bill (CUSIP in the manifest), priced
//    from the official U.S. Treasury Daily Treasury Bill Rates, interpolated to its days
//    to maturity (bank-discount price per 1.00 face). This is the ECMS valuation price.
//  - USDC / USDT (debt): RedStone mainnet reference prices; last value kept if unavailable.
// Blend refuses prices older than 24h, so the relay keeps them fresh.
import { S, U, read, invoke, call, latestTime } from "./core.mjs";
import { redstonePrices } from "../../hosting/lib/redstone.mjs";
import { billCurve, priceBill } from "./treasury.mjs";

const MIN_INTERVAL = 3600n; // do not publish more than hourly unless forced
const STALE_SOON = 16n * 3600n; // always republish before Blend's 24h limit

function sortedPriceMap(entries) {
  return new Map(
    [...entries].sort(([a], [b]) =>
      Buffer.compare(Buffer.from(new S.Address(a).toScVal().toXDR()), Buffer.from(new S.Address(b).toScVal().toXDR())),
    ),
  );
}

export async function currentPrices(m) {
  const keys = ["collateral", "usd", "usdt"];
  const quotes = await Promise.all(
    keys.map((k) => read(m, m.contracts.oracle, "oracle", "lastprice", { asset: { tag: "Stellar", values: [m.contracts[k]] } })),
  );
  return Object.fromEntries(keys.map((k, i) => [k, quotes[i] ? { price: BigInt(quotes[i].price), timestamp: BigInt(quotes[i].timestamp) } : null]));
}

export async function billPrice(m, date = new Date().toISOString().slice(0, 10)) {
  const { latest } = await billCurve();
  const q = priceBill(m.instrument, latest, date);
  return { ...q, quoteDate: latest.date, stroops: BigInt(Math.round(q.price * 1e7)) };
}

export async function refreshPrices(m, publisher, { force = false } = {}) {
  const now = await latestTime(m);
  let existing = null;
  try {
    existing = await currentPrices(m);
  } catch {
    /* oracle not yet initialised */
  }
  const age = existing?.collateral ? now - existing.collateral.timestamp : null;
  if (!force && age !== null && age < MIN_INTERVAL) return { status: "fresh", ageSeconds: Number(age) };

  const bill = await billPrice(m);
  const changed = !existing?.collateral || existing.collateral.price !== bill.stroops;
  if (!force && !changed && age !== null && age < STALE_SOON)
    return { status: "fresh", ageSeconds: Number(age), price: String(bill.stroops), quoteDate: bill.quoteDate };

  let usd = existing?.usd?.price ?? U,
    usdt = existing?.usdt?.price ?? U,
    debtSource = "previous";
  try {
    const rs = await redstonePrices(m, { now: Number(now) });
    usd = rs.prices.get(m.contracts.usd) ?? usd;
    usdt = rs.prices.get(m.contracts.usdt) ?? usdt;
    debtSource = "redstone";
  } catch {
    /* keep previous debt-asset prices */
  }
  const prices = sortedPriceMap([
    [m.contracts.collateral, bill.stroops],
    [m.contracts.usd, usd],
    [m.contracts.usdt, usdt],
  ]);
  const { hash } = await invoke(m, publisher, call(m.contracts.oracle, "oracle", "set_prices", { prices, timestamp: now }));
  return {
    status: "refreshed",
    hash,
    collateral: { price: String(bill.stroops), quoteDate: bill.quoteDate, days: bill.days, discount: bill.discount, source: "U.S. Treasury Daily Treasury Bill Rates" },
    debt: { usd: String(usd), usdt: String(usdt), source: debtSource },
    timestamp: String(now),
  };
}
