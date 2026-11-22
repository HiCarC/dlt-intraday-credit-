import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as V from "../../../lib/live/visitor.mjs";
import type { Payment, Snapshot, Wallets } from "../../../lib/live/visitor.mjs";
import m from "../live-deployment.json";
import { fixed, short } from "../display";
import "./live.css";

// ---------- formatting ----------
const EXPLORER = "https://stellar.expert/explorer/testnet";
const txUrl = (h: string) => `${EXPLORER}/tx/${h}`;
const acctUrl = (a: string) => `${EXPLORER}/${a.startsWith("C") ? "contract" : "account"}/${a}`;
const amt = (n: number, dp = 2) => n.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
const eur = (n: number) => `EUR ${amt(n)}`;
const units = (b: bigint) => fixed(b, 2);
const num = (b: bigint) => Number(b) / 1e7;
const pct = (n: number, dp = 2) => `${(n * 100).toFixed(dp)}%`;
const per100 = (p: number) => (p * 100).toFixed(4);
const utcNow = () => new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC";
const inst = (m as any).instrument as {
  isin: string;
  name: string;
  shortName: string;
  issuer: string;
  maturityDate: string;
  issueDate: string;
  csd: string;
  auction: { date: string; settlementDate: string; averagePrice: number; averageYield: number; volumeEurMn: number };
};
const CASH = (m as any).assets.cash.code as string;
const BILL = (m as any).assets.collateral.code as string;
const LEEWAY = 0.005;

async function api(name: string, body?: unknown) {
  const r = await fetch(`/api/${name}`, body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `Server error ${r.status}`);
  return j;
}

type Entry = { label: string; signer?: string; detail?: string; hash?: string; at: number };
type Saved = {
  wallets: Wallets | null;
  controller: string | null;
  activity: Entry[];
  payment: (Payment & { status: "requested" | "approved" | "paid" }) | null;
  paidOnce: boolean;
};
// Versioned: the ECMS pool replaced the original demo pool.
const KEY = `instantrepo.live.${(m as any).contracts.pool.slice(0, 8)}`;
const empty: Saved = { wallets: null, controller: null, activity: [], payment: null, paidOnce: false };
function load(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (s && s.wallets && s.controller) return { ...empty, ...s };
  } catch {
    /* ignore */
  }
  return empty;
}

const SETUP = [
  { id: "fund", label: "Create participant accounts", detail: "Treasurer and CFO keys generated in this browser; funded with testnet XLM" },
  { id: "trust", label: "Open asset accounts", detail: `Trustlines for ${BILL} and ${CASH}` },
  { id: "deploy", label: "Deploy treasury controller", detail: "Dedicated contract instance bound to the Blend pool" },
  { id: "kyc", label: "Issuer allowlisting and funding", detail: `Holder authorised for ${BILL}; EUR 10,000.00 credited` },
  { id: "route", label: "Credit line approval", detail: "CFO admits the route for 30 days" },
] as const;
type StepState = "idle" | "active" | "done" | "error";

// ---------- primitives ----------
const Spinner = () => <span className="spin" aria-hidden="true" />;
function Tx({ hash, children }: { hash?: string; children?: React.ReactNode }) {
  if (!hash) return <span className="muted">—</span>;
  return (
    <a className="mono" href={txUrl(hash)} target="_blank" rel="noreferrer" title={hash}>
      {children ?? hash.slice(0, 8)}
    </a>
  );
}
function Btn({
  busy,
  children,
  onClick,
  disabled,
  kind = "primary",
}: {
  busy?: boolean;
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  kind?: "primary" | "secondary" | "ghost";
}) {
  return (
    <button type="button" className={`btn ${kind}`} onClick={onClick} disabled={disabled || busy} aria-busy={busy}>
      {busy ? (
        <>
          <Spinner /> Submitting to Stellar
        </>
      ) : (
        children
      )}
    </button>
  );
}
function Field({ label, value, onChange, unit, presets }: { label: string; value: string; onChange: (v: string) => void; unit: string; presets?: [string, string][] }) {
  return (
    <div className="field">
      <label>
        <span className="field-label">{label}</span>
        <span className="field-box">
          <input inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value.replace(/[^0-9.]/g, ""))} />
          <span className="unit">{unit}</span>
        </span>
      </label>
      {presets && presets.length > 0 && (
        <div className="presets">
          {presets.map(([l, v]) => (
            <button type="button" key={l} className={v === value ? "on" : ""} onClick={() => onChange(v)}>
              {l}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
function KV({ rows }: { rows: [React.ReactNode, React.ReactNode, string?][] }) {
  return (
    <dl className="kv">
      {rows.map(([k, v, cls], i) => (
        <div key={i} className={cls}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
function Panel({ title, meta, children, className = "" }: { title: string; meta?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`panel ${className}`} aria-label={title}>
      <header className="panel-head">
        <h2>{title}</h2>
        {meta && <span className="panel-meta">{meta}</span>}
      </header>
      <div className="panel-body">{children}</div>
    </section>
  );
}
const Status = ({ tone, children }: { tone: "ok" | "warn" | "bad" | "info"; children: React.ReactNode }) => <span className={`status ${tone}`}>{children}</span>;
function Note({ tone = "info", children }: { tone?: "ok" | "warn" | "bad" | "info"; children: React.ReactNode }) {
  return <div className={`note ${tone}`}>{children}</div>;
}
function OnChain({ children }: { children: React.ReactNode }) {
  return (
    <details className="onchain">
      <summary>Contract calls</summary>
      <div>{children}</div>
    </details>
  );
}

// ---------- top bar ----------
function TopBar({ wallets, v, onReset }: { wallets: Wallets | null; v: any; onReset?: () => void }) {
  const a = wallets ? { t: V.kp(wallets.business).publicKey(), c: V.kp(wallets.approver).publicKey() } : null;
  return (
    <header className="topbar">
      <div className="brand">
        <span className="mark" aria-hidden="true">
          IR
        </span>
        <b>InstantRepo</b>
        <span className="sep" aria-hidden="true" />
        <span className="product">Collateralised payments · euro government bills</span>
      </div>
      <div className="top-meta">
        <span className="env">
          <i aria-hidden="true" /> Stellar Testnet
        </span>
        <span className="hide-sm">
          Valuation <b>{v?.valuationDate ?? new Date().toISOString().slice(0, 10)}</b>
          {v?.quote?.quoteDate && <> · Quote {v.quote.quoteDate}</>}
        </span>
        {a && (
          <>
            <a className="who" href={acctUrl(a.t)} target="_blank" rel="noreferrer" title={a.t}>
              Treasurer <span className="mono hide-sm">{short(a.t)}</span>
            </a>
            <a className="who" href={acctUrl(a.c)} target="_blank" rel="noreferrer" title={a.c}>
              CFO <span className="mono hide-sm">{short(a.c)}</span>
            </a>
            <button type="button" className="btn ghost small inverse" onClick={onReset}>
              Reset
            </button>
          </>
        )}
      </div>
    </header>
  );
}

// ---------- landing ----------
function Landing({ onStart, steps, error, started, v }: { onStart: () => void; steps: Record<string, { s: StepState; hash?: string }>; error: string; started: boolean; v: any }) {
  const h = v?.appliedHaircut ?? (m as any).risk?.haircut;
  return (
    <main className="landing">
      <section className="intro">
        <p className="kicker">Sandbox · Stellar Testnet</p>
        <h1>Pay suppliers against German government bills, without selling them.</h1>
        <p className="lede">
          A business pledges a tokenised German Federal Treasury bill (Bubill), an asset on the ECB list of eligible collateral, to a Blend lending pool. The bill is
          valued daily from the ECB euro area yield curve, and the Eurosystem (ECMS) haircut is applied. Each supplier payment needs two signatures: the Treasurer and the CFO.
        </p>
        {!started && (
          <div className="cta">
            <button type="button" className="btn primary" onClick={onStart}>
              Open sandbox account
            </button>
            <span className="muted">No wallet required. Creates two participant keys in this browser and a dedicated contract on testnet (about 20 s).</span>
          </div>
        )}
        {!started && (
        <Panel title="Process">
          <ol className="process-list">
            <li>
              <span><b>Acquire collateral.</b> Buy the bill with EURC; settles delivery-versus-payment.</span>
            </li>
            <li>
              <span><b>Pledge.</b> Supply the bill to the pool; credit line = market value × (1 − haircut).</span>
            </li>
            <li>
              <span><b>Pay.</b> Treasurer instructs, CFO approves, the contract borrows and pays the supplier atomically.</span>
            </li>
            <li>
              <span><b>Repay and release.</b> Repay principal and interest; withdraw the collateral.</span>
            </li>
          </ol>
        </Panel>
        )}
        {started && (
          <Panel title="Onboarding" meta={error ? <Status tone="bad">Failed</Status> : Object.values(steps).filter((x) => x.s === "done").length === SETUP.length ? <Status tone="ok">Complete</Status> : <Status tone="info">In progress</Status>}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Step</th>
                  <th scope="col">Detail</th>
                  <th scope="col">Status</th>
                  <th scope="col">Tx</th>
                </tr>
              </thead>
              <tbody aria-live="polite">
                {SETUP.map((st) => {
                  const s = steps[st.id] ?? { s: "idle" as StepState };
                  return (
                    <tr key={st.id}>
                      <td>{st.label}</td>
                      <td className="muted">{st.detail}</td>
                      <td>
                        {s.s === "active" ? (
                          <span className="inline">
                            <Spinner /> Running
                          </span>
                        ) : s.s === "done" ? (
                          <Status tone="ok">Done</Status>
                        ) : s.s === "error" ? (
                          <Status tone="bad">Error</Status>
                        ) : (
                          <span className="muted">Queued</span>
                        )}
                      </td>
                      <td>
                        <Tx hash={s.hash} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {error && (
              <Note tone="bad">
                {error}{" "}
                <button type="button" className="btn ghost small" onClick={onStart}>
                  Retry
                </button>
              </Note>
            )}
          </Panel>
        )}
      </section>
      <aside className="terms">
        <Panel title="Term sheet">
          <KV
            rows={[
              ["Collateral", `${inst.name}`],
              ["ISIN", <span className="mono">{inst.isin}</span>],
              ["Issuer", "Federal Republic of Germany"],
              ["Maturity", inst.maturityDate],
              ["Price", v ? `${per100(v.quote.price)} per 100 (${v.quote.quoteDate})` : "—"],
              ["Valuation", "Daily, ECB AAA euro area yield curve"],
              ["Haircut", h !== undefined ? `${pct(h)} · ECMS category I, CQS 1, [0,1) years` : "—"],
              ["ECB eligible list", v?.eligibility?.listed ? `Listed ${v.eligibility.listDate} · haircut ${pct(v.eligibility.haircut)}` : v ? "—" : "…"],
              ["Credit", "EURC borrowed from Blend V2 pool"],
              ["Controls", "Dual signature per payment, issuer allowlist"],
            ]}
          />
        </Panel>

      </aside>
    </main>
  );
}

// ---------- collateral statement ----------
function Statement({ s, v }: { s: Snapshot; v: any }) {
  const h = 1 - s.cFactor;
  const face = num(s.locked);
  const cv = s.lockedValue;
  const cvah = cv * s.cFactor;
  const credit = num(s.debt);
  const coverage = credit > 0 ? cvah / credit : null;
  const call = credit > 0 && cvah < credit * (1 - LEEWAY);
  const matches = v && Math.abs(v.appliedHaircut - h) < 1e-9;
  return (
    <Panel title="Collateral statement" meta={<span className="mono">{utcNow()}</span>}>
      <KV
        rows={[
          ["Instrument", <span>{inst.shortName} · <span className="mono">{inst.isin}</span></span>],
          ["Nominal pledged", `${amt(face)} face`],
          ["Price (on-chain oracle, EUR)", `${per100(s.price.bill)}`],
          ["Market value (CV)", eur(cv)],
          ["Valuation markdown", pct(0)],
          ["Haircut (H)", <span>{pct(h)} {v && (matches ? <Status tone="ok">ECMS</Status> : <Status tone="warn">Check</Status>)}</span>],
          ["Collateral value after haircut", <b>{eur(cvah)}</b>, "strong"],
          ["Credit outstanding", eur(credit)],
          ["Available to draw", <b>{eur(Math.max(0, cvah - credit / s.lFactor))}</b>, "strong"],
          ["Coverage ratio", coverage === null ? "—" : coverage > 99 ? "> 9,900%" : pct(coverage, 1)],
          [
            "Margin call",
            credit === 0 ? <span className="muted">No credit outstanding</span> : call ? <Status tone="bad">Shortfall {eur(credit - cvah)}</Status> : <Status tone="ok">None</Status>,
          ],
        ]}
      />
      <p className="fine">
        CVAH = CV × (1 − H). Margin call when CVAH falls short of credit by more than {pct(LEEWAY, 1)}. The Blend pool liquidates when its health factor (CVAH ÷ credit) drops
        below 1.00.
      </p>
    </Panel>
  );
}

// ---------- haircut determination ----------
const CAT1 = [
  ["[0,1)", 0.5, 0.5],
  ["[1,3)", 1.0, 2.0],
  ["[3,5)", 1.5, 2.5],
  ["[5,7)", 2.0, 3.0],
  ["[7,10)", 3.0, null],
  ["[10,15)", 4.0, null],
  ["[15,30)", 5.0, null],
  ["[30,∞)", null, null],
] as const;
function Haircut({ v }: { v: any }) {
  if (!v) return null;
  const md = v.model;
  const sched = v.schedule;
  return (
    <Panel
      title="Haircut determination"
      className="wide"
      meta={
        <span>
          Applied <b>{pct(v.appliedHaircut)}</b> · {sched.source.id}
        </span>
      }
    >
      <div className="cols">
        <div>
          <h3>Eurosystem schedule (binding)</h3>
          <KV
            rows={[
              ["Asset type", "Central government debt instrument (Germany)"],
              ["Haircut category", "I"],
              [
                "Credit assessment",
                <span>
                  {v.credit.ranked.map((r: any) => `${r.agency} ${r.rating}`).join(" · ")}
                  <br />
                  <span className="muted">
                    {v.credit.rule} rule → {v.credit.used.agency} {v.credit.used.rating}
                  </span>
                </span>,
              ],
              ["Credit quality step", `CQS ${v.credit.cqs}`],
              ["Residual maturity", `${v.residualYears.toFixed(3)} years · bucket ${sched.bucket}`],
              ["Coupon structure", "Zero coupon"],
              ["Valuation markdowns", <span title={v.markdown.note}>None (EUR vs EUR; no theoretical markdown in category I)</span>],
              ["Applied haircut", <b>{pct(v.appliedHaircut)}</b>, "strong"],
              [
                "ECB eligible assets list",
                v.eligibility?.listed ? (
                  <span>
                    {v.eligibility.haircutCategory} · {pct(v.eligibility.haircut)} ({v.eligibility.listDate}){" "}
                    {v.reconciles ? <Status tone="ok">Reconciles</Status> : <Status tone="warn">Differs</Status>}
                  </span>
                ) : v.eligibility?.error ? (
                  <span className="muted">Unavailable</span>
                ) : (
                  <Status tone="bad">Not listed</Status>
                ),
              ],
            ]}
          />
          <table className="table compact" aria-label="Category I haircut schedule, CQS 1-2">
            <caption>Category I · CQS 1–2 · haircut %, {sched.source.id}</caption>
            <thead>
              <tr>
                <th scope="col">Residual maturity</th>
                <th scope="col" className="r">
                  Fixed / floating
                </th>
                <th scope="col" className="r">
                  Zero coupon
                </th>
              </tr>
            </thead>
            <tbody>
              {CAT1.slice(0, 4).map(([b, f, z]) => (
                <tr key={b} className={b === sched.bucket ? "hit" : ""}>
                  <td className="mono">{b}</td>
                  <td className="r mono">{f?.toFixed(1)}</td>
                  <td className="r mono">{z?.toFixed(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="fine">
            Source:{" "}
            <a href={sched.source.url} target="_blank" rel="noreferrer">
              {sched.source.title}
            </a>
            . The schedule in ECB/2026/27 applies from 30 Nov 2026 and is selected automatically by valuation date. Euro area public sector assets keep the first-best
            rating rule. Cross-checked daily against the{" "}
            <a href={v.sources.eligible.url} target="_blank" rel="noreferrer">
              {v.sources.eligible.title}
            </a>
            .
          </p>
        </div>
        <div>
          <h3>Calibration check (ECB method, observed data)</h3>
          <KV
            rows={[
              ["Data", `${md.series} weekly, ${md.from} to ${md.to} (n = ${md.n})`],
              ["Weekly log-price volatility σ", pct(md.sigmaWeekly, 3)],
              ["Time to liquidation (T2L)", `${md.t2lWeeks} week · assumption`],
              ["σ over T2L (σ√T2L)", pct(md.sigmaT2L, 3)],
              ["PD 1y, CQS 1–2 → over T2L", `${pct(md.pd)} → ${pct(md.pdT2L, 4)}`],
              ["LGD (log loss ℓ)", `${pct(md.lgd, 0)} (ℓ = ${md.logLossAtDefault.toFixed(3)}) · assumption`],
              ["ES99 market risk", pct(md.esMarket, 3)],
              ["ES99 jump-to-default add-on", pct(md.esCredit, 3)],
              ["ES99 total (model haircut)", <b>{pct(md.esTotal, 3)}</b>, "strong"],
              ["Empirical ES99 (historical)", pct(md.esEmpirical, 3)],
              ["Published haircut covers model", v.covered ? <Status tone="ok">Yes · buffer {pct(v.appliedHaircut - md.esTotal, 3)}</Status> : <Status tone="warn">No</Status>],
            ]}
          />
          <pre className="formula">
            {`r_w = −(r_t(τ) − r_{t−1}(τ))·τ   (ln P = −r·τ, constant maturity τ = ${v.quote.days}/365)
σ̃ = σ_w·√T2L     p̃ = 1 − (1 − PD)^(T2L/52)     ℓ = ln(1 − LGD)
X ~ (1 − p̃)·N(0, σ̃²) + p̃·δ(ℓ)     H = 1 − exp(−ES_α(X)),  α = 1%`}
          </pre>
          <p className="fine">
            Method:{" "}
            <a href={v.sources.method.url} target="_blank" rel="noreferrer">
              {v.sources.method.title}
            </a>
            , sections 3.3–3.5. Inputs the ECB does not publish per bucket (T2L, LGD) are marked as assumptions.
          </p>
        </div>
      </div>
    </Panel>
  );
}

// ---------- market data ----------
function Chart({ points }: { points: { date: string; price: number }[] }) {
  if (points.length < 2) return null;
  const W = 560,
    H = 140,
    P = 8;
  const ys = points.map((p) => p.price);
  const lo = Math.min(...ys),
    hi = Math.max(...ys);
  const x = (i: number) => P + (i / (points.length - 1)) * (W - 2 * P);
  const y = (v: number) => H - P - ((v - lo) / (hi - lo || 1)) * (H - 2 * P);
  const d = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.price).toFixed(1)}`).join(" ");
  return (
    <figure className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Price of ${inst.isin}, ${points[0].date} to ${points[points.length - 1].date}`}>
        <line x1={P} x2={W - P} y1={y(hi)} y2={y(hi)} className="gl" />
        <line x1={P} x2={W - P} y1={y(lo)} y2={y(lo)} className="gl" />
        <path d={d} className="line" />
        <circle cx={x(points.length - 1)} cy={y(ys[ys.length - 1])} r={3} className="dot" />
      </svg>
      <figcaption>
        <span>{points[0].date}</span>
        <span>
          High {per100(hi)} · Low {per100(lo)}
        </span>
        <span>{points[points.length - 1].date}</span>
      </figcaption>
    </figure>
  );
}
function Market({ v }: { v: any }) {
  if (!v) return null;
  return (
    <Panel title="Market data" className="wide" meta={<span>Quote {v.quote.quoteDate} · {v.quote.source}</span>}>
      <div className="cols">
        <div>
          <h3>
            {inst.shortName} <span className="mono">{inst.isin}</span>, price per 100
          </h3>
          <Chart points={v.pricePath} />
          <KV
            rows={[
              ["Days to maturity", `${v.quote.days}`],
              ["AAA spot rate r(t), continuous", pct(v.quote.curveRate, 3)],
              ["Issue spread s (vs AAA at auction)", `${(v.quote.spread.spread * 1e4).toFixed(1)} bp`],
              ["Money-market yield (act/360)", pct(v.quote.moneyMarketYield, 3)],
              ["Price", `${per100(v.quote.price)} = exp(−(r + s) × ${v.quote.days}/365)`],
              [`Auction ${inst.auction.date}`, `${inst.auction.averagePrice.toFixed(5)} avg · ${inst.auction.averageYield.toFixed(3)}% · EUR ${amt(inst.auction.volumeEurMn, 0)} mn`],
            ]}
          />
        </div>
        <div>
          <h3>ECB euro area AAA government curve</h3>
          <table className="table compact">
            <thead>
              <tr>
                <th scope="col">Tenor</th>
                <th scope="col" className="r">
                  Spot rate (cont.)
                </th>
              </tr>
            </thead>
            <tbody>
              {v.quote.curve.map((p: any) => (
                <tr key={p.t}>
                  <td>{p.t < 1 ? `${Math.round(p.t * 12)}M` : `${p.t}Y`}</td>
                  <td className="r mono">{p.r.toFixed(3)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="fine">
            Sources:{" "}
            <a href={v.sources.curve.url} target="_blank" rel="noreferrer">
              {v.sources.curve.title}
            </a>
; instrument{" "}
            <a href={v.sources.auction.url} target="_blank" rel="noreferrer">
              {v.sources.auction.title}
            </a>
            ; FX{" "}
            <a href={v.sources.fx.url} target="_blank" rel="noreferrer">
              {v.sources.fx.title}
            </a>
            {v.fx?.usdPerEur ? ` (EUR/USD ${v.fx.usdPerEur} on ${v.fx.date})` : ""}.
          </p>
        </div>
      </div>
    </Panel>
  );
}

// ---------- stress ----------
function Stress({ s, v }: { s: Snapshot; v: any }) {
  const [bp, setBp] = useState(0);
  if (!v) return null;
  const example = s.locked === 0n || s.debt === 0n;
  const face = example ? 10000 : num(s.locked);
  // Example: a fully drawn line (97% of collateral value after haircut).
  const credit = example ? Math.round(10000 * v.quote.price * (1 - v.appliedHaircut) * 0.97) : num(s.debt);
  const t = v.quote.t;
  const r0 = v.quote.rate;
  const price = Math.exp(-(r0 + bp / 10000) * t);
  const cvah = face * price * (1 - v.appliedHaircut);
  const cov = cvah / credit;
  const pStar = (credit * (1 - LEEWAY)) / (face * (1 - v.appliedHaircut));
  const dStar = (-Math.log(pStar) / t - r0) * 10000;
  return (
    <Panel title="Rate shock" meta={example ? "Example: 10,000 face, line 97% drawn" : "Current position"}>
      <label className="slider">
        <span>
          Parallel shift in bill yields <b className="mono">{bp >= 0 ? `+${bp}` : bp} bp</b>
        </span>
        <input type="range" min={-200} max={1000} step={25} value={bp} onChange={(e) => setBp(Number(e.target.value))} />
      </label>
      <KV
        rows={[
          ["Price per 100", per100(price)],
          ["Collateral value after haircut", eur(cvah)],
          ["Credit outstanding", eur(credit)],
          ["Coverage", pct(cov, 1)],
          ["Margin call", cvah < credit * (1 - LEEWAY) ? <Status tone="bad">Yes</Status> : <Status tone="ok">No</Status>],
        ]}
      />
      <p className="fine">
        {dStar <= 0
          ? "The position is below the margin-call trigger."
          : dStar > 1000
            ? `No plausible rate move triggers a margin call at this drawing level (it would take +${amt(dStar, 0)} bp).`
            : `Margin call if bill yields rise by more than ${amt(dStar, 0)} bp.`}{" "}
        Largest weekly price loss observed for this maturity since {v.model.from.slice(0, 4)}: {pct(-v.model.worstWeek, 2)}.
      </p>
    </Panel>
  );
}

// ---------- positions & ledger ----------
function Positions({ s, controller }: { s: Snapshot; controller: string }) {
  const rows: [string, string, string, string, number][] = [
    ["Treasurer wallet", CASH, units(s.wallet?.cash ?? 0n), "1.0000", num(s.wallet?.cash ?? 0n)],
    ["Treasurer wallet", `${BILL} ${inst.isin}`, units(s.wallet?.bill ?? 0n), per100(s.price.bill), num(s.wallet?.bill ?? 0n) * s.price.bill],
    ["Pledged (Blend pool)", `${BILL} ${inst.isin}`, units(s.locked), per100(s.price.bill), s.lockedValue],
    ["Borrowed (Blend pool)", CASH, units(s.debt), "1.0000", -num(s.debt)],
  ];
  const total = rows.reduce((a, r) => a + r[4], 0);
  return (
    <Panel
      title="Positions"
      meta={
        <a href={acctUrl(controller)} target="_blank" rel="noreferrer">
          Controller <span className="mono">{short(controller)}</span>
        </a>
      }
    >
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Account</th>
            <th scope="col">Asset</th>
            <th scope="col" className="r">
              Quantity
            </th>
            <th scope="col" className="r">
              Price
            </th>
            <th scope="col" className="r">
              Value (EUR)
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <td>{r[0]}</td>
              <td>{r[1]}</td>
              <td className="r mono">{r[2]}</td>
              <td className="r mono">{r[3]}</td>
              <td className={`r mono ${r[4] < -0.005 ? "neg" : ""}`}>{r[4] < -0.005 ? `(${amt(-r[4])})` : amt(Math.abs(r[4]))}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" colSpan={4}>
              Net position
            </th>
            <td className="r mono">{amt(total)}</td>
          </tr>
        </tfoot>
      </table>
      <p className="fine">Borrow rate {pct(s.borrowApr)} APR (Blend reserve curve). {BILL} price is per EUR 1.00 face, shown per 100.</p>
    </Panel>
  );
}
function Ledger({ items }: { items: Entry[] }) {
  return (
    <Panel title="Transaction ledger" className="wide" meta={`${items.length} entries`}>
      {items.length === 0 ? (
        <p className="muted">No entries.</p>
      ) : (
        <div className="scroll">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Time (UTC)</th>
                <th scope="col">Event</th>
                <th scope="col">Signer</th>
                <th scope="col">Details</th>
                <th scope="col">Tx</th>
              </tr>
            </thead>
            <tbody>
              {items.map((a, i) => (
                <tr key={i}>
                  <td className="mono nowrap">{new Date(a.at).toISOString().slice(11, 19)}</td>
                  <td>{a.label}</td>
                  <td>{a.signer ?? "—"}</td>
                  <td className="muted">{a.detail ?? ""}</td>
                  <td>
                    <Tx hash={a.hash} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

// ---------- workflow ----------
type Act = (id: string, label: string, signer: string, fn: () => Promise<{ hash?: string; detail?: string } | void>) => Promise<boolean>;
const available = (s: Snapshot) => Math.max(0, s.limit - num(s.debt) / s.lFactor) * s.lFactor;

function Workflow({ s, saved, setSaved, act, busy, error }: { s: Snapshot; saved: Saved; setSaved: (f: (x: Saved) => Saved) => void; act: Act; busy: string | null; error: { id: string; msg: string } | null }) {
  const w = saved.wallets!,
    c = saved.controller!;
  const cash = num(s.wallet?.cash ?? 0n);
  const walletT = s.wallet?.bill ?? 0n;
  const p = saved.payment;
  const done = {
    buy: walletT > 0n || s.locked > 0n || saved.paidOnce,
    lock: s.locked > 0n || saved.paidOnce,
    pay: saved.paidOnce,
    repay: saved.paidOnce && s.debt === 0n && s.locked === 0n,
  };
  const current = !done.buy ? "buy" : !done.lock ? "lock" : !done.pay ? "pay" : "repay";
  const [open, setOpen] = useState<string>(current);
  const prev = useRef(current);
  useEffect(() => {
    if (prev.current !== current && current !== "repay") setOpen(current);
    prev.current = current;
  }, [current]);
  const [buyAmt, setBuyAmt] = useState(() => String(Math.min(8000, Math.floor(cash))));
  const [lockAmt, setLockAmt] = useState("");
  const [payAmt, setPayAmt] = useState("1500");
  const [another, setAnother] = useState(false);
  useEffect(() => {
    if (!lockAmt && walletT > 0n) setLockAmt(String(Math.floor(num(walletT) * 100) / 100));
  }, [walletT, lockAmt]);
  const drafting = !p || (p.status === "paid" && another);
  const paid = p?.status === "paid" && !another;
  const err = (id: string) => (error && error.id === id ? <Note tone="bad">{error.msg}</Note> : null);
  const buyN = Number(buyAmt || 0),
    lockN = Number(lockAmt || 0),
    payN = Number(payAmt || 0);
  const avail = available(s);
  const pAmt = p ? Number(p.amount) / 1e7 : 0;

  const steps = [
    { id: "buy", n: 1, title: "Acquire collateral", status: done.buy ? `${units(walletT + s.locked)} face held` : "Pending" },
    { id: "lock", n: 2, title: "Pledge", status: s.locked > 0n ? `${units(s.locked)} face pledged` : done.lock ? "Released" : "Pending" },
    { id: "pay", n: 3, title: "Supplier payment", status: saved.paidOnce ? "Settled" : p?.status === "approved" ? "Approved" : p?.status === "requested" ? "Awaiting CFO" : "Pending" },
    { id: "repay", n: 4, title: "Repay and release", status: done.repay ? "Closed" : s.debt > 0n ? "Credit outstanding" : "Pending" },
  ];

  const bodies: Record<string, React.ReactNode> = {
    buy: (
      <>
        <p className="task-lede">
          Purchase {inst.shortName} <span className="mono">{inst.isin}</span> at {per100(s.price.bill)} per 100. Settlement is delivery-versus-payment in one transaction.
        </p>
        <Field
          label={`Consideration (${CASH})`}
          value={buyAmt}
          onChange={setBuyAmt}
          unit={CASH}
          presets={[
            ["2,000", "2000"],
            ["5,000", "5000"],
            ["8,000", "8000"],
            ["Max", String(Math.floor(cash * 100) / 100)],
          ]}
        />
        <KV
          rows={[
            ["Nominal (face) received", `${amt(buyN / (s.price.bill || 1))}`],
            ["Cash balance after", eur(cash - buyN)],
          ]}
        />
        <div className="actions">
          <Btn
            busy={busy === "buy"}
            disabled={!!busy || !(buyN > 0) || buyN > cash}
            onClick={() =>
              act("buy", "Collateral purchased (DvP)", "Treasurer + Issuer", async () => {
                const r = await V.trade(m, w, api, "buy", buyAmt);
                return { hash: r.hash, detail: `${eur(Number(r.quote.cash) / 1e7)} for ${amt(Number(r.quote.units) / 1e7)} face @ ${per100(Number(r.quote.price) / 1e7)}` };
              })
            }
          >
            Execute purchase
          </Btn>
          {buyN > cash && <span className="hint">Exceeds cash balance of {eur(cash)}.</span>}
        </div>
        {err("buy")}
        <OnChain>
          One classic Stellar transaction with two payment operations: {CASH} from the Treasurer to the issuer, {BILL} from the issuer to the Treasurer. The issuer pre-signs; the
          Treasurer co-signs after checking both legs. {BILL} is permissioned: only allowlisted holders can receive it.
        </OnChain>
      </>
    ),
    lock: (
      <>
        <p className="task-lede">
          Supply the bill to the Blend pool through your treasury controller. The pool values it at the oracle price × (1 − {pct(1 - s.cFactor)} haircut).
        </p>
        <Field label="Nominal to pledge" value={lockAmt} onChange={setLockAmt} unit="face" presets={walletT > 0n ? [["All", String(Math.floor(num(walletT) * 100) / 100)]] : []} />
        <KV
          rows={[
            ["Market value", eur(lockN * s.price.bill)],
            [`Haircut ${pct(1 - s.cFactor)}`, `(${amt(lockN * s.price.bill * (1 - s.cFactor))})`],
            ["Credit line added", <b>{eur(lockN * s.price.bill * s.cFactor)}</b>, "strong"],
          ]}
        />
        <div className="actions">
          <Btn
            busy={busy === "lock"}
            disabled={!!busy || !(lockN > 0) || lockN > num(walletT) + 0.01}
            onClick={() =>
              act("lock", "Collateral pledged", "Treasurer", async () => {
                const wanted = V.toUnits(lockAmt);
                const amount = wanted >= walletT - 100_000n ? walletT : wanted;
                const r = await V.lock(m, w, c, amount);
                setLockAmt("");
                return { hash: r.hash, detail: `${units(amount)} face` };
              })
            }
          >
            Pledge collateral
          </Btn>
          {walletT === 0n && <span className="hint">No {BILL} in wallet. Complete step 1 first.</span>}
        </div>
        {err("lock")}
        <OnChain>
          <code>controller.supply(amount)</code> moves {BILL} from the Treasurer to the controller and supplies it as collateral to the Blend V2 pool (
          <code>submit</code>, request type 2). Requires an active credit-line approval by the CFO.
        </OnChain>
      </>
    ),
    pay: (
      <>
        <table className="table instr">
          <tbody>
            <tr>
              <th scope="row">Beneficiary</th>
              <td>
                {m.supplier.name}{" "}
                <a className="mono" href={acctUrl(m.supplier.address)} target="_blank" rel="noreferrer">
                  {short(m.supplier.address)}
                </a>
              </td>
            </tr>
            <tr>
              <th scope="row">Reference</th>
              <td className="mono">{p && !drafting ? p.ref : "Assigned on submission"}</td>
            </tr>
            <tr>
              <th scope="row">Amount</th>
              <td>{p && !drafting ? <b>{eur(pAmt)}</b> : "—"}</td>
            </tr>
            <tr>
              <th scope="row">Funding</th>
              <td>Drawn on the credit line (Blend borrow), paid in the same transaction</td>
            </tr>
          </tbody>
        </table>
        {drafting && (
          <>
            <Field
              label={`Amount (${CASH})`}
              value={payAmt}
              onChange={setPayAmt}
              unit={CASH}
              presets={[
                ["500", "500"],
                ["1,500", "1500"],
                ["Max", String(Math.floor(avail * 0.99))],
              ]}
            />
            <div className="actions">
              <Btn
                disabled={!!busy || !(payN > 0) || payN > avail || s.locked === 0n}
                onClick={() =>
                  act("pay", "Payment instruction created", "Treasurer", async () => {
                    const draft = await V.newPayment(m, w, c, V.toUnits(payAmt));
                    setSaved((x) => ({ ...x, payment: { ...draft, status: "requested" } }));
                    setAnother(false);
                    return { detail: `${draft.ref} · ${eur(payN)} to ${m.supplier.name}` };
                  })
                }
              >
                Submit for approval
              </Btn>
              {payN > avail && <span className="hint">Exceeds available credit of {eur(avail)}.</span>}
            </div>
          </>
        )}
        <ol className="signoff">
          <li className={paid || (p && p.status !== "paid") ? "done" : "now"}>
            <span>Treasurer</span> creates the instruction
          </li>
          <li className={paid || p?.status === "approved" ? "done" : p?.status === "requested" ? "now" : ""}>
            <span>CFO</span> approves on-chain
          </li>
          <li className={paid ? "done" : p?.status === "approved" ? "now" : ""}>
            <span>Treasurer</span> executes: borrow and pay atomically
          </li>
        </ol>
        {p?.status === "requested" && (
          <>
            <table className="table compact checks" aria-label="Pre-approval checks">
              <caption>CFO pre-approval checks</caption>
              <tbody>
                <tr>
                  <td>Amount within available collateral value after haircut</td>
                  <td className="r">{pAmt <= avail ? <Status tone="ok">Pass</Status> : <Status tone="bad">Fail</Status>}</td>
                </tr>
                <tr>
                  <td>Beneficiary is a verified supplier</td>
                  <td className="r">
                    <Status tone="ok">Pass</Status>
                  </td>
                </tr>
                <tr>
                  <td>Single-use invoice and nonce; expiry within 24 h (enforced by contract)</td>
                  <td className="r">
                    <Status tone="ok">Pass</Status>
                  </td>
                </tr>
              </tbody>
            </table>
            <div className="actions">
              <Btn
                busy={busy === "approve"}
                disabled={!!busy || pAmt > avail}
                onClick={() =>
                  act("approve", "Payment approved", "CFO", async () => {
                    const r = await V.approvePayment(m, w, c, p);
                    setSaved((x) => ({ ...x, payment: x.payment && { ...x.payment, status: "approved" } }));
                    return { hash: r.hash, detail: `${p.ref} · ${eur(pAmt)}` };
                  })
                }
              >
                Approve as CFO
              </Btn>
              <Btn kind="ghost" disabled={!!busy} onClick={() => setSaved((x) => ({ ...x, payment: null }))}>
                Withdraw instruction
              </Btn>
            </div>
          </>
        )}
        {p?.status === "approved" && (
          <div className="actions">
            <Btn
              busy={busy === "execute"}
              disabled={!!busy}
              onClick={() =>
                act("execute", "Payment settled", "Treasurer", async () => {
                  const r = await V.executePayment(m, w, c, p);
                  setSaved((x) => ({ ...x, payment: x.payment && { ...x.payment, status: "paid" }, paidOnce: true }));
                  return { hash: r.hash, detail: `${p.ref} · ${eur(pAmt)} to ${m.supplier.name}, funded by credit line` };
                })
              }
            >
              Execute payment
            </Btn>
          </div>
        )}
        {paid && p && (
          <Note tone="ok">
            <b>Settled.</b> {m.supplier.name} received {eur(pAmt)}. The Treasurer&apos;s cash balance did not change; the payment was funded by the credit line at{" "}
            {pct(s.borrowApr)} APR, with the bills still pledged.
            <div className="actions">
              {s.debt > 0n && (
                <button type="button" className="btn secondary small" onClick={() => setOpen("repay")}>
                  Continue to repayment
                </button>
              )}
              <button type="button" className="btn ghost small" onClick={() => setAnother(true)}>
                New instruction
              </button>
            </div>
          </Note>
        )}
        {err("pay")}
        {err("approve")}
        {err("execute")}
        <OnChain>
          The CFO signs <code>approve_payment</code> over the exact beneficiary, asset, amount, invoice hash, version, expiry and nonce. The Treasurer then signs <code>pay</code>: the
          controller borrows from Blend (<code>submit</code>, request type 4) and transfers to the beneficiary in the same transaction. Any changed field is rejected; each invoice
          settles once.
        </OnChain>
      </>
    ),
    repay: (
      <>
        {s.debt > 0n || s.locked > 0n ? (
          <KV
            rows={[
              ["Credit outstanding (incl. interest)", <b>{eur(num(s.debt))}</b>, "strong"],
              ["Cash available", eur(cash)],
              ["Collateral pledged", `${units(s.locked)} face`],
            ]}
          />
        ) : (
          <Note tone="ok">
            <b>Closed.</b> Credit repaid and collateral released. Start another cycle from step 1 or 3, or reset the sandbox from the top bar.
          </Note>
        )}
        <div className="actions">
          <Btn
            busy={busy === "repay"}
            disabled={!!busy || s.debt === 0n || cash < num(s.debt) * 1.002}
            onClick={() =>
              act("repay", "Credit repaid", "Treasurer", async () => {
                const r = await V.repayAll(m, w, c);
                return { hash: r.hash, detail: eur(num(s.debt)) };
              })
            }
          >
            Repay in full
          </Btn>
          <Btn
            kind="secondary"
            busy={busy === "unlock"}
            disabled={!!busy || s.locked === 0n || s.debt > 0n}
            onClick={() =>
              act("unlock", "Collateral released", "Treasurer", async () => {
                const r = await V.unlock(m, w, c, s.locked + 10_000_000n);
                return { hash: r.hash, detail: `${units(s.locked)} face` };
              })
            }
          >
            Release collateral
          </Btn>
          {walletT > 0n && (
            <Btn
              kind="ghost"
              busy={busy === "sell"}
              disabled={!!busy}
              onClick={() =>
                act("sell", "Collateral sold (DvP)", "Treasurer + Issuer", async () => {
                  const r = await V.trade(m, w, api, "sell", (Math.floor(num(walletT) * 1e7) / 1e7).toFixed(7));
                  return { hash: r.hash, detail: `${amt(num(walletT))} face for ${eur(Number(r.quote.cash) / 1e7)}` };
                })
              }
            >
              Sell {amt(num(walletT))} face
            </Btn>
          )}
        </div>
        {s.debt > 0n && s.locked > 0n && <p className="hint">Collateral can be released after repayment.</p>}
        {s.debt > 0n && cash < num(s.debt) * 1.002 && <p className="hint">Insufficient cash to repay.</p>}
        {err("repay")}
        {err("unlock")}
        {err("sell")}
        <OnChain>
          <code>repay</code> transfers {CASH} to the pool and closes the liability (any excess is refunded). <code>withdraw</code> returns the collateral; Blend permits it only while
          remaining credit stays covered.
        </OnChain>
      </>
    ),
  };

  return (
    <section className="workflow" aria-label="Workflow">
      <ol className="stepper">
        {steps.map((st) => {
          const isDone = done[st.id as keyof typeof done];
          return (
            <li key={st.id}>
              <button type="button" className={`${open === st.id ? "open" : ""} ${isDone ? "done" : ""} ${current === st.id ? "current" : ""}`} onClick={() => setOpen(st.id)} aria-current={open === st.id ? "step" : undefined}>
                <span className="n">{isDone ? "✓" : st.n}</span>
                <span className="t">
                  <b>{st.title}</b>
                  <small>{st.status}</small>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      <div className="task">{bodies[open] ?? bodies[current]}</div>
    </section>
  );
}

// ---------- app ----------
export default function App() {
  const [saved, setSavedRaw] = useState<Saved>(load);
  const setSaved = useCallback((f: (x: Saved) => Saved) => {
    setSavedRaw((x) => {
      const next = f(x);
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        /* private mode */
      }
      return next;
    });
  }, []);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [val, setVal] = useState<any>(null);
  const [valError, setValError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; msg: string } | null>(null);
  const [setupSteps, setSetupSteps] = useState<Record<string, { s: StepState; hash?: string }>>({});
  const [setupError, setSetupError] = useState("");
  const [started, setStarted] = useState(false);
  const onboarded = !!(saved.wallets && saved.controller);

  useEffect(() => {
    api("prices").catch(() => {}); // keeps the oracle fresh for Blend
    const loadVal = () =>
      api("valuation")
        .then((v) => {
          setVal(v);
          setValError("");
        })
        .catch((e) => setValError(e.message));
    loadVal();
    const t = setInterval(loadVal, 30 * 60_000);
    return () => clearInterval(t);
  }, []);

  const refresh = useCallback(async () => {
    if (!saved.wallets || !saved.controller) return;
    try {
      setSnap(await V.snapshot(m, saved.wallets, saved.controller));
    } catch (e) {
      console.warn(e);
    }
  }, [saved.wallets, saved.controller]);
  useEffect(() => {
    refresh();
    const t = setInterval(() => document.visibilityState === "visible" && refresh(), 15000);
    return () => clearInterval(t);
  }, [refresh]);

  const start = async () => {
    setStarted(true);
    setSetupError("");
    setSetupSteps({});
    const wallets = V.newWallets();
    try {
      const controller = await V.onboard(m, wallets, api, (id, s, hash) => setSetupSteps((x) => ({ ...x, [id]: { s, hash: hash ?? x[id]?.hash } })));
      setSaved(() => ({ ...empty, wallets, controller, activity: [{ label: "Account opened", signer: "System", detail: "EUR 10,000.00 credited · credit line approved", at: Date.now() }] }));
    } catch (e: any) {
      setSetupError(e.message ?? String(e));
    }
  };
  const act: Act = async (id, label, signer, fn) => {
    setBusy(id);
    setError(null);
    try {
      const r = await fn();
      setSaved((x) => ({ ...x, activity: [{ label, signer, detail: r?.detail, hash: r?.hash, at: Date.now() }, ...x.activity].slice(0, 50) }));
      await refresh();
      return true;
    } catch (e: any) {
      setError({ id, msg: e.message ?? String(e) });
      return false;
    } finally {
      setBusy(null);
    }
  };
  const reset = () => {
    if (!confirm("Reset the sandbox and create new participant accounts? Existing testnet records remain on chain.")) return;
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* ignore */
    }
    setSavedRaw(empty);
    setSnap(null);
    setStarted(false);
    setSetupSteps({});
  };
  const banner = useMemo(
    () => (valError ? <div className="banner warn">Valuation service unavailable ({valError}). On-chain figures are still shown.</div> : null),
    [valError],
  );

  return (
    <div className="app">
      <TopBar wallets={saved.wallets} v={val} onReset={reset} />
      {banner}
      {!onboarded && <Landing onStart={start} steps={setupSteps} error={setupError} started={started} v={val} />}
      {onboarded && !snap && (
        <main className="loading">
          <Spinner /> Loading positions from Stellar
        </main>
      )}
      {onboarded && snap && (
        <main className="console">
          <div className="grid">
            <Workflow s={snap} saved={saved} setSaved={setSaved} act={act} busy={busy} error={error} />
            <Statement s={snap} v={val} />
          </div>
          <Haircut v={val} />
          <div className="grid even">
            <Positions s={snap} controller={saved.controller!} />
            <Stress s={snap} v={val} />
          </div>
          <Market v={val} />
          <Ledger items={saved.activity} />
        </main>
      )}
      <footer className="foot">
        <p>
          Sandbox on Stellar testnet. {BILL} mirrors German Bubill {inst.isin} (Eurosystem-eligible, haircut category I) and is valued from ECB data, but it is a demo token
          with no value or claim. {CASH} here is not Circle EURC. Haircuts follow the Eurosystem schedule and calibration method.
        </p>
        <p>
          <a href="https://github.com/HiCarC/Stellar-2026-InstantRepo" target="_blank" rel="noreferrer">
            Source
          </a>{" "}
          ·{" "}
          <a href={acctUrl((m as any).contracts.pool)} target="_blank" rel="noreferrer">
            Blend pool
          </a>{" "}
          ·{" "}
          <a href={acctUrl((m as any).contracts.oracle)} target="_blank" rel="noreferrer">
            Oracle
          </a>
        </p>
      </footer>
    </div>
  );
}
