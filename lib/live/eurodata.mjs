// Real euro-area data for the collateral valuation (server side).
//  - Instrument: ESM 3.375% notes due 8 April 2030 (EU000A2SCA15), a digitally native note issued
//    on Clearstream D7 and settled delivery-versus-payment in central bank money through the
//    Eurosystem's Pontes (terms pinned in the manifest).
//  - Price: the most recent exchange price (clean, per 100) from the public onvista bond page,
//    which aggregates German venues (gettex, Tradegate, Stuttgart, Munich, ...). ECMS values at the
//    dirty price, so accrued interest (ACT/ACT ICMA) is added.
//  - Fallback when no market price can be read: theoretical valuation (Art. 134 of Guideline (EU)
//    2015/510) from the ECB euro area AAA curve + the bond's observed spread, plus the valuation
//    markdown that Guideline (EU) 2016/65, Art. 3 and Table 4 require for haircut categories II-V.
//  - Volatility: weekly constant-maturity repricing of the bond's cash flows on 20 years of the
//    ECB AAA curve (the bond itself has only traded since November 2026).
//  - FX: ECB euro reference rate USD/EUR (prices the secondary debt asset, USDC, in EUR).
//  - Eligibility cross-check: ECB list of eligible marketable assets (daily file).
import { gunzipSync } from "node:zlib";
import { residualYears, scheduleHaircut, creditAssessment, calibrate, theoreticalMarkdown, SOURCES } from "./ecms.mjs";

const ECB = "https://data-api.ecb.europa.eu/service/data";
const CURVE_TENORS = [
  ["SR_3M", 0.25],
  ["SR_6M", 0.5],
  ["SR_1Y", 1],
  ["SR_2Y", 2],
  ["SR_3Y", 3],
  ["SR_4Y", 4],
  ["SR_5Y", 5],
];
const AAA = "YC/B.U2.EUR.4F.G_N_A.SV_C_YM."; // AAA-rated euro area central government bonds
export const DATA_SOURCES = {
  curve: { title: "ECB Data Portal, euro area AAA government yield curve (YC)", url: "https://data.ecb.europa.eu/data/datasets/YC" },
  fx: { title: "ECB euro reference exchange rate (EXR)", url: "https://data.ecb.europa.eu/data/datasets/EXR" },
  eligible: { title: "ECB list of eligible marketable assets", url: "https://www.ecb.europa.eu/paym/coll/assets/html/list-MID.en.html" },
  rates: { title: "ECB key interest rates (FM)", url: "https://data.ecb.europa.eu/data/datasets/FM" },
};
// Calibration inputs the ECB does not publish per bucket (shown as assumptions).
export const ASSUMPTIONS = { t2lWeeks: 1, pd: 0.001, lgd: 0.4, lookbackYears: 20 };

const UA = { "user-agent": "Mozilla/5.0 (compatible; DLT-Intraday-Credit-demo/1.0)", accept: "text/html,text/csv,application/json,*/*" };
async function get(label, url, binary = false) {
  try {
    const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(25000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return binary ? Buffer.from(await r.arrayBuffer()) : await r.text();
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
function parseCsv(text) {
  const [head, ...rows] = text.trim().split(/\r?\n/);
  const cols = head.split(",");
  return rows.map((r) => Object.fromEntries(r.split(",").map((v, i) => [cols[i], v])));
}
const DAY = 86400_000;
const ms = (d) => Date.parse(d + "T00:00:00Z");
const daysBetween = (a, b) => Math.round((ms(b) - ms(a)) / DAY);
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const addYears = (d, y) => {
  const x = new Date(ms(d));
  x.setUTCFullYear(x.getUTCFullYear() + y);
  return iso(x);
};
const today = () => iso(Date.now());

// ---------- ECB AAA curve ----------
/** Daily AAA spot curves since `start`, newest first: [{date, points:[{t, r}]}] (r in %, continuous). */
export function aaaCurves(start = addYears(today(), -ASSUMPTIONS.lookbackYears)) {
  return cached(`aaa:${start}`, 3 * 3600_000, async () => {
    const keys = CURVE_TENORS.map(([k]) => k).join("+");
    const csv = await get("ECB yield curve", `${ECB}/${AAA}${keys}?startPeriod=${start}&format=csvdata&detail=dataonly`);
    const byDate = new Map();
    for (const row of parseCsv(csv)) {
      const tenor = CURVE_TENORS.find(([k]) => row.KEY.endsWith("." + k));
      const r = Number(row.OBS_VALUE);
      if (!tenor || row.OBS_VALUE === "" || !Number.isFinite(r)) continue;
      if (!byDate.has(row.TIME_PERIOD)) byDate.set(row.TIME_PERIOD, []);
      byDate.get(row.TIME_PERIOD).push({ t: tenor[1], r });
    }
    const out = [...byDate.entries()]
      .filter(([, p]) => p.length === CURVE_TENORS.length)
      .map(([date, points]) => ({ date, points: points.sort((a, b) => a.t - b.t) }))
      .sort((a, b) => (a.date < b.date ? 1 : -1));
    if (!out.length) throw new Error("ECB yield curve: no observations");
    return out;
  });
}
export function rateAt(points, t) {
  if (t <= points[0].t) return points[0].r;
  for (let i = 1; i < points.length; i++)
    if (t <= points[i].t) {
      const w = (t - points[i - 1].t) / (points[i].t - points[i - 1].t);
      return points[i - 1].r + w * (points[i].r - points[i - 1].r);
    }
  return points[points.length - 1].r;
}
export const curveOn = (curves, date) => curves.find((c) => c.date <= date) ?? curves[curves.length - 1];

// ---------- bond arithmetic (annual coupon, ACT/ACT ICMA) ----------
/** Regular coupon dates, ascending, starting with the notional start of the first period. */
function couponDates(bond) {
  const out = [];
  for (let k = 0; ; k++) {
    const d = addYears(bond.maturityDate, -k);
    out.unshift(d);
    if (d <= bond.issueDate) break;
  }
  return out;
}
/** Accrued interest per 100 nominal on `date`. */
export function accrued(bond, date) {
  const ds = couponDates(bond);
  const i = ds.findIndex((d) => d > date);
  if (i <= 0) return 0;
  const start = ds[i - 1] < bond.issueDate ? bond.issueDate : ds[i - 1];
  return (bond.coupon.rate * Math.max(0, daysBetween(start, date))) / daysBetween(ds[i - 1], ds[i]);
}
/** Remaining cash flows per 100 nominal after `date`: [{date, t (years ACT/365), amount}]. */
export function cashFlows(bond, date) {
  const ds = couponDates(bond);
  return ds
    .slice(1)
    .map((d, i) => {
      // A short first period pays a pro-rata coupon (ACT/ACT ICMA).
      const start = ds[i] < bond.issueDate ? bond.issueDate : ds[i];
      const coupon = (bond.coupon.rate * daysBetween(start, d)) / daysBetween(ds[i], d);
      return { date: d, t: daysBetween(date, d) / 365, amount: coupon + (d === bond.maturityDate ? 100 : 0) };
    })
    .filter((f) => f.date > date);
}
/** Dirty price per 100 from a curve (continuous spot rates in %) plus a spread (decimal). */
export function modelDirty(flows, curve, spread) {
  return flows.reduce((a, f) => a + f.amount * Math.exp(-(rateAt(curve.points, f.t) / 100 + spread) * f.t), 0);
}
/** Spread over the curve that reproduces a dirty price. */
export function impliedSpread(flows, curve, dirty) {
  let lo = -0.05,
    hi = 0.05;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (modelDirty(flows, curve, mid) > dirty) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
/** ICMA yield to maturity (annual compounding) and durations from a dirty price. */
export function yieldAndDuration(flows, dirty) {
  const pv = (y) => flows.reduce((a, f) => a + f.amount / Math.pow(1 + y, f.t), 0);
  let lo = -0.05,
    hi = 0.2;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (pv(mid) > dirty) lo = mid;
    else hi = mid;
  }
  const y = (lo + hi) / 2;
  const mac = flows.reduce((a, f) => a + (f.t * f.amount) / Math.pow(1 + y, f.t), 0) / dirty;
  return { ytm: y, macaulay: mac, modified: mac / (1 + y) };
}

// ---------- market price ----------
/**
 * Latest exchange prices from the public onvista bond page (server side only).
 * Uses the venue with the most recent last price; lists all venues.
 */
export function marketQuote(bond) {
  return cached(`mkt:${bond.isin}`, 15 * 60_000, async () => {
    const html = await get("Exchange quotes", bond.sources.quote.url);
    const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!m) throw new Error("Exchange quotes: page format changed");
    const snap = JSON.parse(m[1])?.props?.pageProps?.data?.snapshot;
    if (snap?.instrument?.isin !== bond.isin) throw new Error("Exchange quotes: ISIN mismatch");
    const venues = (snap.quoteList?.list ?? [])
      .filter((q) => Number.isFinite(q.last) && q.datetimeLast)
      .map((q) => ({ venue: q.market?.name ?? q.market?.codeMarket, last: q.last, bid: q.bid ?? null, ask: q.ask ?? null, at: q.datetimeLast }))
      .sort((a, b) => (a.at < b.at ? 1 : -1));
    if (!venues.length) throw new Error("Exchange quotes: no prices");
    const best = venues[0];
    const ageDays = (Date.now() - Date.parse(best.at)) / DAY;
    if (ageDays > 5) throw new Error(`Exchange quotes: last price is ${ageDays.toFixed(0)} days old`);
    const f = snap.bondsFigures ?? {};
    return {
      clean: best.last,
      bid: best.bid,
      ask: best.ask,
      venue: best.venue,
      at: best.at,
      venues: venues.slice(0, 8),
      published: { ytm: f.yieldToMaturity ?? null, modifiedDuration: f.modifyDuration ?? null, accrued: f.accruedInterest ?? null },
    };
  });
}

/** ECB reference rate: USD per 1 EUR (latest). */
export function eurUsd() {
  return cached("fx", 3 * 3600_000, async () => {
    const rows = parseCsv(await get("ECB FX", `${ECB}/EXR/D.USD.EUR.SP00.A?lastNObservations=1&format=csvdata&detail=dataonly`));
    const r = rows[rows.length - 1];
    return { date: r.TIME_PERIOD, usdPerEur: Number(r.OBS_VALUE) };
  });
}

/** ECB key interest rates in % (latest change): deposit facility, main refinancing, marginal lending. */
export function keyRates() {
  return cached("rates", 6 * 3600_000, async () => {
    const rows = parseCsv(await get("ECB key rates", `${ECB}/FM/B.U2.EUR.4F.KR.DFR+MRR_FR+MLFR.LEV?lastNObservations=1&format=csvdata&detail=dataonly`));
    const by = Object.fromEntries(rows.map((r) => [r.KEY.split(".")[6], { rate: Number(r.OBS_VALUE), since: r.TIME_PERIOD }]));
    return { deposit: by.DFR, mro: by.MRR_FR, marginalLending: by.MLFR };
  });
}

/** Look the ISIN up in the ECB's daily list of eligible marketable assets. */
export function eligibility(isin) {
  return cached(`elig:${isin}`, 12 * 3600_000, async () => {
    const page = await get("ECB eligible assets page", DATA_SOURCES.eligible.url);
    const href = page.match(/href="([^"]*ea_csv_(\d{6})\.csv\.gz)"/);
    if (!href) throw new Error("ECB eligible assets: file link not found");
    const file = await get("ECB eligible assets file", new URL(href[1], "https://www.ecb.europa.eu").href, true);
    const text = gunzipSync(file).toString("utf16le").replace(/^﻿/, "");
    const lines = text.split(/\r?\n/);
    const head = lines[0].split("\t");
    const line = lines.find((l) => l.startsWith(isin + "\t"));
    const listDate = `20${href[2].slice(0, 2)}-${href[2].slice(2, 4)}-${href[2].slice(4, 6)}`;
    if (!line) return { listed: false, listDate, assets: lines.length - 1 };
    const row = Object.fromEntries(line.split("\t").map((v, i) => [head[i], v]));
    return {
      listed: true,
      listDate,
      assets: lines.length - 1,
      haircutCategory: row.HAIRCUT_CATEGORY,
      haircut: Number(row.HAIRCUT) / 100,
      denomination: row.DENOMINATION,
      issuer: row.ISSUER_NAME,
      csd: row.ISSUER_CSD,
      issuance: row.ISSUANCE_DATE?.slice(0, 10),
      maturity: row.MATURITY_DATE?.slice(0, 10),
    };
  });
}

/** Weekly constant-maturity log-price returns of the bond's remaining cash flows, from the AAA curve. */
function weeklyReturns(curves, flows, spread) {
  const weeks = new Map();
  for (const c of [...curves].reverse()) {
    const d = new Date(ms(c.date));
    weeks.set(iso(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY), c);
  }
  const weekly = [...weeks.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  const returns = [];
  for (let i = 1; i < weekly.length; i++) {
    if (daysBetween(weekly[i - 1][0], weekly[i][0]) > 14) continue;
    returns.push(Math.log(modelDirty(flows, weekly[i][1], spread) / modelDirty(flows, weekly[i - 1][1], spread)));
  }
  return { returns, from: weekly[0]?.[0], to: weekly[weekly.length - 1]?.[0] };
}

/**
 * Collateral price per 1.00 nominal for the oracle: dirty price x (1 - valuation markdown).
 * Market price when available, otherwise theoretical (with the markdown).
 */
export async function collateralQuote(bond, date = today()) {
  const curves = await aaaCurves();
  const latest = curves[0];
  const flows = cashFlows(bond, date);
  const ai = accrued(bond, date);
  const residual = residualYears(bond.maturityDate, date);
  let market = null,
    marketError = null;
  try {
    market = await marketQuote(bond);
  } catch (e) {
    marketError = e.message;
  }
  // Spread to the AAA curve: implied by today's market price, or the one pinned at setup.
  const spread = market ? impliedSpread(flows, latest, market.clean + ai) : bond.reference.spread;
  const modelClean = modelDirty(flows, latest, spread) - ai;
  const method = market ? "market" : "theoretical";
  const clean = market ? market.clean : modelClean;
  const dirty = clean + ai;
  const markdown = method === "theoretical" ? theoreticalMarkdown(residual) : { markdown: 0, pct: 0, bucket: null };
  return {
    method,
    clean,
    accrued: ai,
    dirty,
    markdown,
    price: (dirty / 100) * (1 - markdown.markdown),
    market,
    marketError,
    model: { clean: modelClean, spread, curveDate: latest.date },
    curveDate: latest.date,
    ...yieldAndDuration(flows, dirty),
    flows,
    residual,
  };
}

/** Full ECMS valuation report for the pledged instrument. */
export async function valuationReport(bond, date = today()) {
  const curves = await aaaCurves();
  const latest = curves[0];
  const q = await collateralQuote(bond, date);
  const credit = creditAssessment(bond.ratings, date, { euroAreaPublic: bond.euroAreaPublic });
  const schedule = scheduleHaircut({ category: bond.haircutCategory, cqs: credit.cqs, residual: q.residual, coupon: bond.couponType, date });
  const hist = weeklyReturns(curves, q.flows, q.model.spread);
  const model = calibrate(hist.returns, ASSUMPTIONS);
  const [fx, elig, rates] = await Promise.all([
    eurUsd().catch((e) => ({ error: e.message })),
    eligibility(bond.isin).catch((e) => ({ error: e.message })),
    keyRates().catch((e) => ({ error: e.message })),
  ]);
  // Model clean price per 1.00 since pricing, from each day's curve at today's spread.
  const pricePath = curves
    .filter((c) => c.date >= bond.pricingDate)
    .slice(0, 90)
    .reverse()
    .map((c) => ({ date: c.date, price: (modelDirty(cashFlows(bond, c.date), c, q.model.spread) - accrued(bond, c.date)) / 100 }));
  const { flows, ...quote } = q;
  return {
    valuationDate: date,
    instrument: bond,
    quote: {
      ...quote,
      quoteDate: q.market ? q.market.at.slice(0, 10) : latest.date,
      source: q.market ? `Exchange price, ${q.market.venue}` : "Theoretical: ECB AAA curve + spread",
      curve: latest.points,
      cashFlows: flows,
    },
    residualYears: q.residual,
    credit,
    schedule,
    appliedHaircut: schedule?.haircut ?? null,
    markdown: {
      fx: 0,
      theoretical: q.markdown.markdown,
      bucket: q.markdown.bucket,
      note:
        q.method === "market"
          ? "Valued at a market price: no theoretical-valuation markdown. EUR collateral against EUR credit: no FX markdown."
          : `No usable market price (${q.marketError}). The bond is theoretically valued, so the category II–V markdown of ${q.markdown.pct}% applies (Guideline (EU) 2016/65, Art. 3, Table 4).`,
    },
    collateralFactor: (1 - q.markdown.markdown) * (1 - (schedule?.haircut ?? 0)),
    eligibility: elig,
    reconciles: elig?.listed ? Math.abs(elig.haircut - (schedule?.haircut ?? -1)) < 1e-9 : null,
    fx,
    rates,
    model: { ...model, series: "ECB AAA spot curve (YC G_N_A), bond cash flows repriced weekly", from: hist.from, to: hist.to, assumptions: ASSUMPTIONS },
    covered: schedule ? schedule.haircut >= model.esTotal : null,
    pricePath,
    sources: { ...DATA_SOURCES, quote: bond.sources.quote, issuer: bond.sources.issuer, schedule: schedule?.source, markdown: SOURCES.markdown, method: SOURCES.method },
    leeway: 0.005,
  };
}
