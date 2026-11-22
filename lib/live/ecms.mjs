// Eurosystem (ECMS) valuation haircut engine. Pure functions: browser and server.
//
// Sources (primary):
//  - Guideline (EU) 2016/65 (ECB/2015/35), Annex Table 2, consolidated 6 May 2024:
//    haircuts for marketable assets in haircut categories I-IV.
//  - Guideline amending (EU) 2016/65, ECB/2026/27 of 22 Sep 2026, Annex Table 2,
//    applied by NCBs from 30 November 2026.
//  - Article 2: central government debt -> category I; international organisations other than
//    the EU (e.g. the ESM) -> category II. Article 3(a) + Table 4: theoretically valued assets in
//    categories II-V take an additional valuation markdown.
//  - ECB Occasional Paper 312 (March 2023), "The valuation haircuts applied to eligible
//    marketable assets for ECB credit operations": calibration method (sections 3.3-3.5):
//    weekly log-price volatility scaled by sqrt(T2L in weeks); 1y PD rescaled
//    p~ = 1-(1-PD)^(T2L/52); mixture of N(0, sigma~) and a jump to default with log loss
//    l = ln(1-LGD); expected shortfall at alpha = 1% (ES99); haircut = 1 - exp(-logES).
//    PD upper bound for CQS 1&2 = 0.10% (Table 1). LGD range 40%-70% by asset class.
//    Collateral value after haircuts: CVAH = CVBH x (1 - H - ADO), CVBH = (1 - MKD) x CV.
//    Margin-call leeway "normally set at 0.5% of the liquidity provided" (footnote 16).

export const SOURCES = {
  schedule2024: {
    id: "ECB/2015/35",
    title: "Guideline (EU) 2016/65, Annex Table 2 (consolidated 6 May 2024)",
    url: "https://eur-lex.europa.eu/eli/guideline/2016/65",
  },
  schedule2026: {
    id: "ECB/2026/27",
    title: "Guideline amending (EU) 2016/65, Annex Table 2, applied from 30 Nov 2026",
    url: "https://www.ecb.europa.eu/pub/pdf/legal/ecb.leg_gui_2026_26.en.pdf",
  },
  markdown: {
    id: "ECB/2015/35 Art. 3, Table 4",
    title: "Guideline (EU) 2016/65, Art. 3(a) and Annex Table 4 (consolidated 30 March 2026): markdowns for theoretically valued assets",
    url: "https://eur-lex.europa.eu/legal-content/EN/TXT/PDF/?uri=CELEX%3A02015O0035-20260330",
  },
  method: {
    id: "ECB OP 312",
    title: "ECB Occasional Paper 312 (2023): calibration of valuation haircuts",
    url: "https://www.ecb.europa.eu/pub/pdf/scpops/ecb.op312~3f4457b95c.en.pdf",
  },
};

export const BUCKETS = [
  [0, 1],
  [1, 3],
  [3, 5],
  [5, 7],
  [7, 10],
  [10, 15],
  [15, 30],
  [30, Infinity],
];
const bucketLabel = ([a, b]) => `[${a},${b === Infinity ? "∞" : b})`;

// rows: buckets; columns: Cat I fixed, Cat I zero, Cat II fixed, Cat II zero, III f, III z, IV f, IV z
const T2024 = {
  "1-2": [
    [0.5, 0.5, 1.0, 1.0, 1.0, 1.0, 7.5, 7.5],
    [1.0, 2.0, 1.5, 2.5, 2.0, 3.0, 10.0, 11.5],
    [1.5, 2.5, 2.5, 3.5, 3.0, 4.5, 12.0, 13.0],
    [2.0, 3.0, 3.5, 4.5, 4.5, 6.0, 14.0, 15.0],
    [3.0, 4.0, 4.5, 6.5, 6.0, 8.0, 16.0, 17.5],
    [4.0, 5.0, 6.5, 8.5, 7.5, 10.0, 18.0, 22.5],
    [5.0, 6.0, 8.0, 11.5, 9.0, 13.0, 21.0, 25.0],
    [6.0, 9.0, 10.0, 13.0, 11.0, 16.0, 24.0, 31.5],
  ],
  3: [
    [5.0, 5.0, 5.5, 5.5, 6.5, 6.5, 11.5, 11.5],
    [6.0, 7.0, 7.5, 10.5, 9.5, 12.0, 18.5, 20.0],
    [8.5, 10.0, 11.0, 16.0, 13.0, 18.0, 23.0, 27.0],
    [10.0, 11.5, 12.5, 17.0, 15.0, 21.5, 25.5, 29.5],
    [11.5, 13.0, 14.0, 21.0, 17.0, 23.5, 26.5, 31.5],
    [12.5, 14.0, 17.0, 25.5, 19.5, 28.0, 28.5, 35.0],
    [13.5, 15.0, 20.0, 28.5, 22.0, 31.0, 31.5, 39.0],
    [14.0, 17.0, 22.0, 32.5, 25.0, 35.5, 34.5, 43.0],
  ],
};
const T2026 = {
  "1-2": [
    [0.5, 0.5, 1.0, 1.0, 1.5, 1.5, 7.0, 7.0],
    [1.0, 2.0, 1.5, 2.5, 2.5, 3.5, 8.5, 9.5],
    [1.5, 2.5, 2.5, 4.0, 3.5, 5.0, 10.0, 11.5],
    [2.0, 3.0, 3.5, 5.0, 5.0, 7.0, 12.0, 14.0],
    [3.0, 4.5, 4.5, 6.5, 7.0, 9.5, 14.0, 17.0],
    [4.0, 6.0, 6.0, 8.0, 9.0, 11.5, 17.0, 22.0],
    [5.0, 7.0, 8.0, 11.0, 14.0, 17.5, 21.0, 27.0],
    [7.0, 10.0, 11.0, 14.0, 18.0, 22.0, 25.0, 33.0],
  ],
  3: [
    [2.5, 2.5, 3.5, 3.5, 6.0, 6.0, 12.5, 12.5],
    [4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 15.0, 16.0],
    [6.0, 7.5, 8.5, 10.0, 10.0, 11.5, 17.5, 19.5],
    [8.0, 9.5, 10.5, 12.5, 12.0, 14.0, 20.0, 22.5],
    [10.5, 12.5, 13.0, 16.0, 14.5, 17.5, 23.0, 26.5],
    [12.5, 14.5, 16.0, 21.0, 18.0, 23.0, 27.0, 33.0],
    [15.0, 18.0, 20.0, 26.0, 22.0, 28.0, 33.0, 41.0],
    [18.0, 21.0, 24.0, 32.0, 28.0, 36.0, 40.0, 50.0],
  ],
};
export const SCHEDULE_2026_FROM = "2026-11-30";

/** Pick the schedule in force on a valuation date (YYYY-MM-DD). */
export function scheduleFor(date) {
  return date >= SCHEDULE_2026_FROM ? { table: T2026, source: SOURCES.schedule2026 } : { table: T2024, source: SOURCES.schedule2024 };
}

// ECAF: AAA..AA- = CQS 1, A+..A- = CQS 2, BBB+..BBB- = CQS 3.
const SCALE = ["AAA", "AA+", "AA", "AA-", "A+", "A", "A-", "BBB+", "BBB", "BBB-"];
const MOODYS = { Aaa: "AAA", Aa1: "AA+", Aa2: "AA", Aa3: "AA-", A1: "A+", A2: "A", A3: "A-", Baa1: "BBB+", Baa2: "BBB", Baa3: "BBB-" };
export const normRating = (r) => MOODYS[r] ?? r;
export function cqsOf(rating) {
  const i = SCALE.indexOf(normRating(rating));
  if (i < 0) return null;
  return i <= 3 ? 1 : i <= 6 ? 2 : 3;
}
/**
 * From 30 Nov 2026 (ECB/2026/26) most private-sector and non-euro-area public sector assets
 * use the second-best rating; euro-area public sector assets keep the first-best rating.
 */
export function creditAssessment(ratings, date, { euroAreaPublic = false } = {}) {
  const ranked = [...ratings].map((r) => ({ ...r, scale: normRating(r.rating) })).sort((a, b) => SCALE.indexOf(a.scale) - SCALE.indexOf(b.scale));
  const rule = date >= SCHEDULE_2026_FROM && !euroAreaPublic ? "second-best" : "first-best";
  const used = rule === "second-best" ? ranked[1] ?? ranked[0] : ranked[0];
  return { rule, used, cqs: cqsOf(used.scale), ranked };
}

export function residualYears(maturity, date) {
  return (Date.parse(maturity + "T00:00:00Z") - Date.parse(date + "T00:00:00Z")) / (365 * 86400_000);
}

/** Schedule lookup: category I-IV, CQS, residual maturity, coupon ("fixed" | "floating" | "zero"). */
export function scheduleHaircut({ category = 1, cqs, residual, coupon = "zero", date }) {
  const { table, source } = scheduleFor(date);
  const row = BUCKETS.findIndex(([a, b]) => residual >= a && residual < b);
  if (row < 0 || !cqs || cqs > 3) return null;
  const col = (category - 1) * 2 + (coupon === "zero" ? 1 : 0);
  const t = table[cqs === 3 ? 3 : "1-2"];
  const pct = t[row][col];
  const base = (category - 1) * 2;
  // The category's column pair (fixed/floating, zero coupon) for every maturity bucket, for display.
  const rows = BUCKETS.map((b, i) => [bucketLabel(b), t[i][base], t[i][base + 1]]);
  return { haircut: pct / 100, pct, bucket: bucketLabel(BUCKETS[row]), row, col, category, coupon, cqsGroup: cqs === 3 ? "3" : "1–2", rows, source };
}

// Table 4: valuation markdown (%) for haircut categories II-V when theoretically valued, by residual maturity.
const MARKDOWN = [1.5, 2.5, 3.0, 3.5, 4.5, 6.0, 8.0, 13.0];
export function theoreticalMarkdown(residual) {
  const row = BUCKETS.findIndex(([a, b]) => residual >= a && residual < b);
  const pct = MARKDOWN[Math.max(0, row)];
  return { markdown: pct / 100, pct, bucket: bucketLabel(BUCKETS[Math.max(0, row)]), source: SOURCES.markdown };
}

// ---------- normal distribution ----------
export const pdf = (x) => Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
export function cdf(x) {
  // W. J. Cody-style rational approximation via erfc (|err| < 1.2e-7)
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.5 * z);
  const r =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))),
    );
  return x >= 0 ? 1 - r / 2 : r / 2;
}
export function inv(p) {
  // Acklam's inverse normal CDF (relative error < 1.2e-9)
  const a = [-39.69683028665376, 220.9460984245205, -275.928510446969, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - lo) return -inv(1 - p);
  const q = p - 0.5,
    r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/**
 * Expected shortfall (as a positive log-loss) of the mixture
 *   X = l with probability p, X ~ N(0, s) with probability 1-p
 * at tail probability alpha (OP 312, section 3.5, three cases by where alpha falls).
 */
export function mixtureLogES(alpha, s, p, l) {
  const ap = (1 - p) * cdf(l / s); // continuous mass below the default loss l
  let tail;
  if (alpha <= ap) {
    const z = inv(alpha / (1 - p));
    tail = -(1 - p) * s * pdf(z);
  } else if (alpha <= ap + p) {
    tail = -(1 - p) * s * pdf(l / s) + (alpha - ap) * l;
  } else {
    const z = inv((alpha - p) / (1 - p));
    tail = p * l - (1 - p) * s * pdf(z);
  }
  return -tail / alpha;
}

/**
 * Re-run the ECB calibration for one bucket from observed weekly log-price returns.
 * Returns market-only, credit-only and combined ES99 haircuts, plus an empirical check.
 */
export function calibrate(weeklyReturns, { t2lWeeks = 1, pd = 0.001, lgd = 0.4, alpha = 0.01 } = {}) {
  const n = weeklyReturns.length;
  const mean = weeklyReturns.reduce((a, b) => a + b, 0) / n;
  const sigmaW = Math.sqrt(weeklyReturns.reduce((a, r) => a + (r - mean) ** 2, 0) / (n - 1));
  const sigma = sigmaW * Math.sqrt(t2lWeeks);
  const p = 1 - Math.pow(1 - pd, t2lWeeks / 52);
  const l = Math.log(1 - lgd);
  const logMarket = mixtureLogES(alpha, sigma, 0, l);
  const logTotal = mixtureLogES(alpha, sigma, p, l);
  const h = (x) => 1 - Math.exp(-x);
  // Empirical (historical) ES99 of weekly returns, scaled to T2L (multi-model cross-check).
  const sorted = [...weeklyReturns].sort((a, b) => a - b);
  const k = Math.max(1, Math.floor(alpha * n));
  const empLog = (-sorted.slice(0, k).reduce((a, b) => a + b, 0) / k) * Math.sqrt(t2lWeeks);
  return {
    n,
    alpha,
    t2lWeeks,
    pd,
    lgd,
    sigmaWeekly: sigmaW,
    sigmaT2L: sigma,
    pdT2L: p,
    logLossAtDefault: l,
    esMarket: h(logMarket),
    esCredit: h(logTotal) - h(logMarket),
    esTotal: h(logTotal),
    esEmpirical: h(empLog),
    worstWeek: sorted[0],
  };
}

/**
 * Collateral valuation statement in ECMS terms.
 * CV = units x price; CVBH = (1-MKD) CV; CVAH = CVBH (1-H-ADO).
 */
export function valuation({ units, price, haircut, markdown = 0, addOn = 0, credit = 0, leeway = 0.005 }) {
  const cv = units * price;
  const cvbh = (1 - markdown) * cv;
  const cvah = cvbh * (1 - haircut - addOn);
  const coverage = credit > 0 ? cvah / credit : null;
  return {
    cv,
    cvbh,
    cvah,
    credit,
    excess: cvah - credit,
    coverage,
    marginCall: credit > 0 && cvah < credit * (1 - leeway),
    marginCallAmount: credit > 0 && cvah < credit * (1 - leeway) ? credit - cvah : 0,
  };
}
