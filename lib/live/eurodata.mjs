// Real euro-area data for the collateral valuation (server side).
//  - Instrument: German Federal Treasury discount paper (Bubill), Bundesrepublik Deutschland,
//    as issued by the Finanzagentur (ISIN, auction price, maturity pinned in the manifest).
//  - Curve: ECB Data Portal, euro area yield curve for AAA-rated central government bonds
//    (dataset YC, Svensson model, continuously compounded spot rates), every TARGET day.
//  - Price: theoretical value P = exp(-(r_AAA(t) + s) * t), with s the bill's spread to the
//    AAA curve observed at its auction. Category I assets carry no theoretical-valuation
//    markdown (Guideline (EU) 2016/65, Art. 3: markdown applies to categories II-V only).
//  - FX: ECB euro reference rate USD/EUR (prices the secondary debt asset, USDC, in EUR).
//  - Eligibility cross-check: ECB list of eligible marketable assets (daily file).
import { gunzipSync } from "node:zlib";
import { residualYears, scheduleHaircut, creditAssessment, calibrate, SOURCES } from "./ecms.mjs";

const ECB = "https://data-api.ecb.europa.eu/service/data";
const CURVE_TENORS = [
  ["SR_3M", 0.25],
  ["SR_6M", 0.5],
  ["SR_9M", 0.75],
  ["SR_1Y", 1],
  ["SR_2Y", 2],
];
const AAA = "YC/B.U2.EUR.4F.G_N_A.SV_C_YM."; // AAA-rated euro area central government bonds
export const DATA_SOURCES = {
  curve: { title: "ECB Data Portal, euro area AAA government yield curve (YC)", url: "https://data.ecb.europa.eu/data/datasets/YC" },
  fx: { title: "ECB euro reference exchange rate (EXR)", url: "https://data.ecb.europa.eu/data/datasets/EXR" },
  auction: { title: "Deutsche Finanzagentur, issuance results", url: "https://www.deutsche-finanzagentur.de/en/federal-securities/issuances/issuance-results" },
  eligible: { title: "ECB list of eligible marketable assets", url: "https://www.ecb.europa.eu/paym/coll/assets/html/list-MID.en.html" },
};
// Sovereign ratings of the Federal Republic of Germany used for the ECAF credit quality step (static input).
export const RATINGS = [
  { agency: "S&P Global", rating: "AAA" },
  { agency: "Moody's", rating: "Aaa" },
  { agency: "Fitch", rating: "AAA" },
  { agency: "Morningstar DBRS", rating: "AAA" },
];
// Calibration inputs the ECB does not publish per bucket (shown as assumptions).
export const ASSUMPTIONS = { t2lWeeks: 1, pd: 0.001, lgd: 0.4, lookbackYears: 20 };

const UA = { "user-agent": "Mozilla/5.0 (compatible; InstantRepo-demo/1.0)", accept: "text/csv,application/json,*/*" };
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
const daysBetween = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400_000);
const isoAddYears = (y) => {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() + y);
  return d.toISOString().slice(0, 10);
};

/** Daily AAA spot curves since `start`, newest first: [{date, points:[{t, r}]}] (r in %, continuous). */
export function aaaCurves(start = isoAddYears(-ASSUMPTIONS.lookbackYears)) {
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
const curveOn = (curves, date) => curves.find((c) => c.date <= date) ?? curves[curves.length - 1];

/** Spread of the bill to the AAA curve at its auction (continuous compounding, decimal). */
export function issueSpread(instrument, curves) {
  const a = instrument.auction;
  const t0 = daysBetween(a.settlementDate, instrument.maturityDate) / 365;
  const y0 = -Math.log(a.averagePrice / 100) / t0;
  const c = curveOn(curves, a.date);
  return { spread: y0 - rateAt(c.points, t0) / 100, yieldCc: y0, curveDate: c.date, t0 };
}

/** Theoretical price per 1.00 face on `date` from a curve. */
export function priceBill(instrument, curve, spread, date) {
  const days = Math.max(0, daysBetween(date, instrument.maturityDate));
  if (days === 0) return { days, rate: 0, price: 1 };
  const t = days / 365;
  const r = rateAt(curve.points, t) / 100 + spread;
  return { days, t, curveRate: rateAt(curve.points, t) / 100, rate: r, price: Math.exp(-r * t), moneyMarketYield: (Math.exp(r * t) - 1) * (360 / days) };
}

/** ECB reference rate: USD per 1 EUR (latest). */
export function eurUsd() {
  return cached("fx", 3 * 3600_000, async () => {
    const rows = parseCsv(await get("ECB FX", `${ECB}/EXR/D.USD.EUR.SP00.A?lastNObservations=1&format=csvdata&detail=dataonly`));
    const r = rows[rows.length - 1];
    return { date: r.TIME_PERIOD, usdPerEur: Number(r.OBS_VALUE) };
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

/** Weekly constant-maturity log-price returns at the bill's residual maturity (from the AAA curve). */
function weeklyReturns(curves, t) {
  const weeks = new Map();
  for (const c of [...curves].reverse()) {
    const d = new Date(c.date + "T00:00:00Z");
    const monday = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86400_000).toISOString().slice(0, 10);
    weeks.set(monday, c);
  }
  const weekly = [...weeks.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  const returns = [];
  for (let i = 1; i < weekly.length; i++) {
    if (daysBetween(weekly[i - 1][0], weekly[i][0]) > 14) continue;
    const r0 = rateAt(weekly[i - 1][1].points, t) / 100,
      r1 = rateAt(weekly[i][1].points, t) / 100;
    returns.push(-(r1 - r0) * t); // ln P = -r t at constant maturity
  }
  return { returns, from: weekly[0]?.[0], to: weekly[weekly.length - 1]?.[0] };
}

export async function billQuote(instrument, date = new Date().toISOString().slice(0, 10)) {
  const curves = await aaaCurves();
  const latest = curves[0];
  const sp = issueSpread(instrument, curves);
  return { ...priceBill(instrument, latest, sp.spread, date), curveDate: latest.date, spread: sp };
}

/** Full ECMS valuation report for the pledged instrument. */
export async function valuationReport(instrument, date = new Date().toISOString().slice(0, 10)) {
  const curves = await aaaCurves();
  const latest = curves[0];
  const sp = issueSpread(instrument, curves);
  const quote = priceBill(instrument, latest, sp.spread, date);
  const residual = residualYears(instrument.maturityDate, date);
  const credit = creditAssessment(RATINGS, date, { euroAreaPublic: true });
  const schedule = scheduleHaircut({ category: 1, cqs: credit.cqs, residual, coupon: "zero", date });
  const hist = weeklyReturns(curves, Math.max(quote.t ?? 0.25, 1 / 52));
  const model = calibrate(hist.returns, ASSUMPTIONS);
  const [fx, elig] = await Promise.all([eurUsd().catch((e) => ({ error: e.message })), eligibility(instrument.isin).catch((e) => ({ error: e.message }))]);
  const pricePath = curves
    .slice(0, 60)
    .reverse()
    .map((c) => ({ date: c.date, ...priceBill(instrument, c, sp.spread, c.date) }))
    .filter((p) => p.days > 0);
  return {
    valuationDate: date,
    instrument,
    quote: {
      ...quote,
      quoteDate: latest.date,
      source: "ECB AAA euro area government curve + issue spread",
      curve: latest.points,
      spread: sp,
    },
    residualYears: residual,
    credit,
    schedule,
    appliedHaircut: schedule?.haircut ?? null,
    markdown: {
      fx: 0,
      theoretical: 0,
      note: "EUR collateral against EUR credit: no FX valuation markdown. Theoretical-valuation markdowns apply to haircut categories II–V only (Guideline (EU) 2016/65, Table 4); this is category I.",
    },
    eligibility: elig,
    reconciles: elig?.listed ? Math.abs(elig.haircut - (schedule?.haircut ?? -1)) < 1e-9 : null,
    fx,
    model: { ...model, series: "ECB AAA spot curve (YC G_N_A)", from: hist.from, to: hist.to, assumptions: ASSUMPTIONS },
    covered: schedule ? schedule.haircut >= model.esTotal : null,
    pricePath,
    sources: { ...DATA_SOURCES, schedule: schedule?.source, method: SOURCES.method },
    leeway: 0.005,
  };
}
