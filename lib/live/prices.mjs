// Oracle upkeep for the live demo (testnet). Base currency: EUR.
//  - ESM2030 (collateral): the pledged ESM note at its exchange price + accrued interest, per
//    1.00 nominal; without a market price, the theoretical price less the ECMS valuation markdown
//    (lib/live/eurodata.mjs).
//  - TEUR (cash leg / credit): 1.00 EUR.
//  - USDC (second debt reserve): 1 / ECB EUR-USD reference rate.
// Blend refuses prices older than 24h, so the relay keeps them fresh.
import { S, U, read, invoke, call, latestTime } from "./core.mjs";
import { collateralQuote, eurUsd } from "./eurodata.mjs";

const MIN_INTERVAL = 3600n; // do not publish more than hourly unless forced
const STALE_SOON = 16n * 3600n; // always republish before Blend's 24h limit
const KEYS = ["collateral", "cash", "alt"];

function sortedPriceMap(entries) {
  return new Map(
    [...entries].sort(([a], [b]) =>
      Buffer.compare(Buffer.from(new S.Address(a).toScVal().toXDR()), Buffer.from(new S.Address(b).toScVal().toXDR())),
    ),
  );
}

export async function currentPrices(m) {
  const quotes = await Promise.all(
    KEYS.map((k) => read(m, m.contracts.oracle, "oracle", "lastprice", { asset: { tag: "Stellar", values: [m.contracts[k]] } })),
  );
  return Object.fromEntries(KEYS.map((k, i) => [k, quotes[i] ? { price: BigInt(quotes[i].price), timestamp: BigInt(quotes[i].timestamp) } : null]));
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

  const bill = await collateralQuote(m.instrument);
  const billStroops = BigInt(Math.round(bill.price * 1e7));
  let alt = existing?.alt?.price ?? U,
    fxDate = null;
  try {
    const fx = await eurUsd();
    alt = BigInt(Math.round((1 / fx.usdPerEur) * 1e7));
    fxDate = fx.date;
  } catch {
    /* keep previous USDC price */
  }
  const changed = !existing?.collateral || existing.collateral.price !== billStroops || existing.alt?.price !== alt;
  if (!force && !changed && age !== null && age < STALE_SOON) return { status: "fresh", ageSeconds: Number(age), price: String(billStroops) };

  const prices = sortedPriceMap([
    [m.contracts.collateral, billStroops],
    [m.contracts.cash, U],
    [m.contracts.alt, alt],
  ]);
  const { hash } = await invoke(m, publisher, call(m.contracts.oracle, "oracle", "set_prices", { prices, timestamp: now }));
  return {
    status: "refreshed",
    hash,
    collateral: { price: String(billStroops), method: bill.method, clean: bill.clean, accrued: bill.accrued, markdown: bill.markdown.markdown },
    cash: { price: String(U) },
    alt: { price: String(alt), fxDate },
    timestamp: String(now),
  };
}
