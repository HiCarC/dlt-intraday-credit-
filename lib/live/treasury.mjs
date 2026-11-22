// Real US Treasury bill data for the collateral valuation (server side).
//  - Price: U.S. Department of the Treasury "Daily Treasury Bill Rates" (official closing
//    indicative bid quotes of the on-the-run bills), linearly interpolated to the pledged
//    bill's days to maturity. Bank-discount price: P = 1 - d * days / 360.
//  - History for volatility: Federal Reserve H.15 secondary-market T-bill rates via FRED
//    (DTB3 / DTB6 / DTB1YR, discount basis), at the maturity nearest to the pledged bill.
import { residualYears, scheduleHaircut, creditAssessment, calibrate, SOURCES } from "./ecms.mjs";

const TENORS = [
  ["4 WEEKS", 28],
  ["6 WEEKS", 42],
  ["8 WEEKS", 56],
  ["13 WEEKS", 91],
  ["17 WEEKS", 119],
  ["26 WEEKS", 182],
  ["52 WEEKS", 364],
];
export const DATA_SOURCES = {
  curve: {
    title: "U.S. Treasury, Daily Treasury Bill Rates",
    url: "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_bill_rates",
  },
  history: { title: "Federal Reserve H.15 via FRED", url: "https://fred.stlouisfed.org/series/" },
  auction: { title: "U.S. Treasury Fiscal Data, auctions", url: "https://fiscaldata.treasury.gov/datasets/treasury-securities-auctions-data/" },
};
// Sovereign ratings of the United States used for the ECAF credit quality step (static input).
export const RATINGS = [
  { agency: "S&P Global", rating: "AA+" },
  { agency: "Moody's", rating: "Aa1" },
  { agency: "Fitch", rating: "AA+" },
];
// Calibration assumptions not published per bucket by the ECB (documented in the UI).
export const ASSUMPTIONS = {
  t2lWeeks: 1, // time to liquidation for haircut category I (most liquid); ECB: "at most a few weeks" for marketable assets
  pd: 0.001, // CQS 1&2 one-year PD upper bound (OP 312, Table 1)
  lgd: 0.4, // lower end of the ECB's 40%-70% LGD range, applied to central government debt
  lookbackYears: 20,
};

const UA = { "user-agent": "Mozilla/5.0 (compatible; InstantRepo-demo/1.0)", accept: "text/csv,application/json,*/*" };
async function get(label, url) {
  try {
    const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.text();
  } catch (e) {
    throw new Error(`${label}: ${e.message}${e.cause?.code ? " " + e.cause.code : ""}`);
  }
}
const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  return value;
}
const iso = (mdy) => {
  const [m, d, y] = mdy.split("/");
  return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
};
function parseCsv(text) {
  const [head, ...rows] = text.trim().split(/\r?\n/);
  const cols = head.split(",").map((c) => c.replace(/"/g, "").trim());
  return rows.map((r) => Object.fromEntries(r.split(",").map((v, i) => [cols[i], v.replace(/"/g, "").trim()])));
}

/** Latest official bill curve (bank discount and coupon-equivalent, %). */
export function billCurve() {
  return cached("curve", 30 * 60_000, async () => {
    try {
      return await treasuryCurve();
    } catch (e) {
      const fb = await fredCurve();
      return { ...fb, fallback: `${e.message}; using Federal Reserve H.15 bill rates` };
    }
  });
}
/** Fallback curve: Federal Reserve H.15 secondary-market bill rates (discount basis). */
async function fredCurve() {
  const ids = [["DTB4WK", 28], ["DTB3", 91], ["DTB6", 182], ["DTB1YR", 364]];
  const series = await Promise.all(ids.map(async ([id]) => parseCsv(await get(`FRED ${id}`, `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${new Date(Date.now() - 400 * 86400_000).toISOString().slice(0, 10)}`))));
  const byDate = new Map();
  series.forEach((rows, k) => {
    for (const row of rows) {
      const v = row[ids[k][0]];
      if (v === "" || v === ".") continue;
      const date = row.observation_date ?? row.DATE;
      const d = Number(v);
      if (!byDate.has(date)) byDate.set(date, []);
      // coupon-equivalent (investment) yield from bank discount: y = 365 d / (360 - d t)
      byDate.get(date).push({ days: ids[k][1], discount: d, ce: (365 * d) / (360 - (d / 100) * ids[k][1]) });
    }
  });
  const parsed = [...byDate.entries()]
    .map(([date, points]) => ({ date, points }))
    .filter((r) => r.points.length >= 3)
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  if (!parsed.length) throw new Error("FRED bill curve empty");
  return { latest: parsed[0], recent: parsed.slice(0, 260), source: "Federal Reserve H.15 via FRED" };
}
function treasuryCurve() {
  return (async () => {
    const year = new Date().getUTCFullYear();
    let rows = [];
    for (const y of [year, year - 1]) {
      const url = `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${y}/all?type=daily_treasury_bill_rates&field_tdr_date_value=${y}&page&_format=csv`;
      rows = rows.concat(parseCsv(await get("treasury.gov bill rates", url)));
      if (rows.length >= 260) break;
    }
    const parsed = rows
      .map((row) => ({
        date: iso(row.Date),
        points: TENORS.map(([name, days]) => ({
          days,
          discount: Number(row[`${name} BANK DISCOUNT`]),
          ce: Number(row[`${name} COUPON EQUIVALENT`]),
        })).filter((p) => Number.isFinite(p.discount) && p.discount > 0),
      }))
      .filter((r) => r.points.length >= 3)
      .sort((a, b) => (a.date < b.date ? 1 : -1));
    if (!parsed.length) throw new Error("Treasury bill curve empty");
    return { latest: parsed[0], recent: parsed.slice(0, 260), source: "U.S. Treasury" };
  })();
}

function interp(points, days, field) {
  const p = [...points].sort((a, b) => a.days - b.days);
  if (days <= p[0].days) return p[0][field];
  if (days >= p[p.length - 1].days) return p[p.length - 1][field];
  for (let i = 1; i < p.length; i++)
    if (days <= p[i].days) {
      const w = (days - p[i - 1].days) / (p[i].days - p[i - 1].days);
      return p[i - 1][field] + w * (p[i][field] - p[i - 1][field]);
    }
}
const daysBetween = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400_000);

/** Price per 1.00 face of the pledged bill on `date` from a curve row. */
export function priceBill(instrument, curveRow, date) {
  const days = Math.max(0, daysBetween(date, instrument.maturityDate));
  if (days === 0) return { days, discount: 0, yield: 0, price: 1 };
  const discount = interp(curveRow.points, days, "discount");
  const ce = interp(curveRow.points, days, "ce");
  return { days, discount, yield: ce, price: 1 - (discount / 100) * (days / 360) };
}

function fredSeries(days) {
  return days <= 135 ? "DTB3" : days <= 273 ? "DTB6" : "DTB1YR";
}

/** Weekly constant-maturity log-price returns for the bill's residual maturity. */
export function weeklyReturns(days) {
  const series = fredSeries(days);
  return cached(`fred:${series}:${days}`, 6 * 3600_000, async () => {
    const rows = parseCsv(await get(`FRED ${series}`, `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${series}`));
    const since = new Date();
    since.setUTCFullYear(since.getUTCFullYear() - ASSUMPTIONS.lookbackYears);
    const sinceIso = since.toISOString().slice(0, 10);
    const obs = rows
      // Missing days are empty strings ("" would read as 0%): drop them explicitly.
      .filter((row) => row[series] !== "" && row[series] !== ".")
      .map((row) => ({ date: row.observation_date ?? row.DATE, rate: Number(row[series]) }))
      .filter((o) => o.date >= sinceIso && Number.isFinite(o.rate));
    // Last observation of each ISO week.
    const weeks = new Map();
    for (const o of obs) {
      const d = new Date(o.date + "T00:00:00Z");
      const monday = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86400_000).toISOString().slice(0, 10);
      weeks.set(monday, o);
    }
    const weekly = [...weeks.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
    const tau = days / 360;
    const returns = [];
    for (let i = 1; i < weekly.length; i++) {
      const gapDays = daysBetween(weekly[i - 1][0], weekly[i][0]);
      if (gapDays > 14) continue; // series gaps (e.g. 1-year bill not issued 2001-2008)
      const p0 = 1 - (weekly[i - 1][1].rate / 100) * tau;
      const p1 = 1 - (weekly[i][1].rate / 100) * tau;
      returns.push(Math.log(p1) - Math.log(p0));
    }
    return {
      series,
      from: weekly[0]?.[0],
      to: weekly[weekly.length - 1]?.[0],
      returns,
      lastYear: weekly.slice(-53).map(([, o]) => ({ date: o.date, rate: o.rate })),
    };
  });
}

/** Full ECMS valuation report for the pledged instrument. */
export async function valuationReport(instrument, date = new Date().toISOString().slice(0, 10)) {
  const { latest, recent, source: curveSource, fallback } = await billCurve();
  const quote = priceBill(instrument, latest, date);
  const residual = residualYears(instrument.maturityDate, date);
  const credit = creditAssessment(RATINGS, date);
  const schedule = scheduleHaircut({ category: 1, cqs: credit.cqs, residual, coupon: "zero", date });
  const hist = await weeklyReturns(quote.days || 1);
  const model = calibrate(hist.returns, ASSUMPTIONS);
  // Price path of this bill over the last year of official quotes (pull to par + rate moves).
  const pricePath = recent
    .slice(0, 60)
    .reverse()
    .map((row) => ({ date: row.date, ...priceBill(instrument, row, row.date) }))
    .filter((p) => p.days > 0);
  return {
    valuationDate: date,
    instrument,
    quote: { ...quote, quoteDate: latest.date, curve: latest.points, source: curveSource, fallback },
    residualYears: residual,
    credit,
    schedule,
    appliedHaircut: schedule?.haircut ?? null,
    markdown: { fx: 0, theoretical: 0, note: "Credit and collateral are both USD: no FX valuation markdown. Official market quote: no theoretical-valuation markdown." },
    model: { ...model, series: hist.series, from: hist.from, to: hist.to, assumptions: ASSUMPTIONS },
    covered: schedule ? schedule.haircut >= model.esTotal : null,
    history: hist.lastYear,
    pricePath,
    sources: { ...DATA_SOURCES, schedule: schedule?.source, method: SOURCES.method },
    leeway: 0.005,
  };
}

/** Most recently issued 52-week bill (used when provisioning the demo token). */
export async function latestBill(term = "52-Week") {
  const url = `https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/accounting/od/auctions_query?filter=security_type:eq:Bill,security_term:eq:${term}&sort=-auction_date&page%5Bsize%5D=1&fields=cusip,security_term,auction_date,issue_date,maturity_date,high_discnt_rate,high_investment_rate,price_per100`;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Fiscal Data unavailable (${r.status})`);
  const a = (await r.json()).data[0];
  return {
    cusip: a.cusip,
    name: `U.S. Treasury Bill ${a.security_term}`,
    issuer: "United States Department of the Treasury",
    term: a.security_term,
    auctionDate: a.auction_date,
    issueDate: a.issue_date,
    maturityDate: a.maturity_date,
    auctionDiscountRate: Number(a.high_discnt_rate),
    auctionInvestmentRate: Number(a.high_investment_rate),
    auctionPrice: Number(a.price_per100),
    coupon: "zero",
    currency: "USD",
    haircutCategory: 1,
  };
}
