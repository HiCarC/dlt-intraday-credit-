import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as V from "../../../lib/live/visitor.mjs";
import type { Payment, Snapshot, Wallets } from "../../../lib/live/visitor.mjs";
import m from "../live-deployment.json";
import { fixed, short } from "../display";
import { Flow, PLAN, money, type FlowRow } from "./Flow";
import "./live.css";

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
  wkn: string;
  name: string;
  shortName: string;
  issuer: string;
  issuerType: string;
  pricingDate: string;
  issueDate: string;
  maturityDate: string;
  coupon: { rate: number; frequency: number; dayCount: string; firstCouponDate: string };
  volumeEurMn: number;
  orderBookEurMn: number;
  listing: string;
  infrastructure: { register: string; csd: string; settlement: string; agent: string; leads: string };
  sources: Record<string, { title: string; url: string }>;
};
// Continuous spot rate (%) from the ECB curve points, linear in maturity (as on the server).
function rateAt(points: { t: number; r: number }[], t: number) {
  if (t <= points[0].t) return points[0].r;
  for (let i = 1; i < points.length; i++)
    if (t <= points[i].t) return points[i - 1].r + ((t - points[i - 1].t) / (points[i].t - points[i - 1].t)) * (points[i].r - points[i - 1].r);
  return points[points.length - 1].r;
}
const CASH = (m as any).assets.cash.code as string;
const BILL = (m as any).assets.collateral.code as string;
const LEEWAY = 0.005;

async function api(name: string, body?: unknown) {
  const r = await fetch(`/api/${name}`, body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `Server error ${r.status}`);
  return j;
}

type Entry = { id?: string; label: string; signer?: string; detail?: string; hash?: string; value?: number; units?: number; at: number };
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
  { id: "fund", label: "Create Bank A's two signers: liquidity desk and Head of Treasury" },
  { id: "trust", label: "Open bond and cash accounts" },
  { id: "deploy", label: "Deploy Bank A's contract" },
  { id: "kyc", label: "Admit Bank A as bondholder; opening balance €10m" },
  { id: "route", label: "Activate the intraday credit line" },
] as const;
type StepState = "idle" | "active" | "done" | "error";

const Spinner = () => <span className="spin" aria-hidden="true" />;
const Check = () => (
  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
    <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const Ext = () => (
  <svg className="ext" viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
    <path d="M9 3h4v4M13 3L7 9M12 9v4H3V4h4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
function Tx({ hash, children }: { hash?: string; children?: React.ReactNode }) {
  if (!hash) return <span className="muted">n/a</span>;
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
function TopBar({ wallets, onReset }: { wallets: Wallets | null; onReset?: () => void }) {
  const bankA = wallets ? V.kp(wallets.business).publicKey() : null;
  return (
    <header className="topbar">
      <div className="brand">
        <span className="mark" aria-hidden="true">
          IR
        </span>
        <b>InstantRepo</b>
        <span className="sep" aria-hidden="true" />
        <span className="product">Central bank liquidity against a tokenised bond</span>
      </div>
      <div className="top-meta">
        <span className="env">
          <i aria-hidden="true" /> Stellar testnet
        </span>
        {bankA && (
          <>
            <a className="who" href={acctUrl(bankA)} target="_blank" rel="noreferrer" title={bankA}>
              Bank A on the explorer <Ext />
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

function Landing({ onStart, steps, error, started }: { onStart: () => void; steps: Record<string, { s: StepState; hash?: string }>; error: string; started: boolean }) {
  return (
    <main className="landing">
      <section className="intro">
        <h1>A bank borrows from its central bank against a tokenised bond, then pays.</h1>
        <p className="lede">
          Bank A needs to make a {money(5e6)} payment this morning, but its incoming payments arrive this afternoon. It pledges a tokenised bond to the central bank,
          gets intraday credit, pays, and repays at the end of the day. Four steps, each a real transaction.
        </p>
        <p className="facts">
          Simulation with the European Stability Mechanism&apos;s (ESM) 3.375% 2030 bond, issued on DLT and settled delivery versus payment (DvP): an asset the
          Eurosystem accepts as collateral, with its haircut calculated as the ECB does.
        </p>
        {!started ? (
          <div className="cta">
            <button type="button" className="btn primary" onClick={onStart}>
              Start as Bank A
            </button>
            <span className="muted">No wallet needed. About 20 seconds to set up.</span>
          </div>
        ) : (
          <ol className="setup" aria-live="polite">
            {SETUP.map((st) => {
              const s = steps[st.id]?.s ?? "idle";
              return (
                <li key={st.id} className={s}>
                  {s === "active" ? <Spinner /> : <span className="dot" aria-hidden="true" />}
                  {st.label}
                </li>
              );
            })}
            {error && (
              <li className="error">
                {error}{" "}
                <button type="button" className="btn ghost small" onClick={onStart}>
                  Retry
                </button>
              </li>
            )}
          </ol>
        )}
      </section>
      <section className="stage">
        <Flow rows={planRows(null)} txUrl={txUrl} />
      </section>
    </main>
  );
}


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
    <Panel title="ECMS collateral pool statement" meta={<span className="mono">{utcNow()}</span>}>
      <KV
        rows={[
          ["Instrument", <span>{inst.shortName} · <span className="mono">{inst.isin}</span></span>],
          ["Nominal pledged", `EUR ${amt(face)}`],
          ["Price incl. accrued (on-chain oracle)", `${per100(s.price.bill)} per 100`],
          ["Collateral value before haircut", eur(cv)],
          [
            "Valuation markdown",
            v ? (v.markdown.theoretical > 0 ? `${pct(v.markdown.theoretical, 1)} (theoretical price), included in the oracle price` : `${pct(0)} (market price)`) : "n/a",
          ],
          ["Haircut (H)", <span>{pct(h)} {v && (matches ? <Status tone="ok">ECMS</Status> : <Status tone="warn">Check</Status>)}</span>],
          ["Collateral value after haircut", <b>{eur(cvah)}</b>, "strong"],
          ["Intraday credit used", eur(credit)],
          ["Unused credit line", <b>{eur(Math.max(0, cvah - credit / s.lFactor))}</b>, "strong"],
          ["Coverage ratio", coverage === null ? "n/a" : coverage > 99 ? "> 9,900%" : pct(coverage, 1)],
          [
            "Margin call",
            credit === 0 ? <span className="muted">No credit outstanding</span> : call ? <Status tone="bad">Shortfall {eur(credit - cvah)}</Status> : <Status tone="ok">None</Status>,
          ],
        ]}
      />
      <p className="fine">
        CV = nominal × (clean price + accrued interest); CVAH = CV × (1 − markdown) × (1 − H). Margin call when CVAH falls short of credit by more than {pct(LEEWAY, 1)}. The
        Blend pool liquidates when its health factor (CVAH ÷ credit) drops below 1.00.
      </p>
    </Panel>
  );
}

const ROMAN = ["", "I", "II", "III", "IV", "V"];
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
              ["Asset type", "Debt instrument of an international organisation other than the EU (ESM)"],
              ["Haircut category", `${ROMAN[sched.category]} · Guideline (EU) 2016/65, Art. 2(b)(iii)`],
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
              ["Coupon structure", `Fixed, ${inst.coupon.rate.toFixed(3)}%`],
              [
                "Valuation markdown",
                v.markdown.theoretical > 0 ? (
                  <span>
                    {pct(v.markdown.theoretical, 1)} · theoretical price, Table 4 bucket {v.markdown.bucket}
                  </span>
                ) : (
                  <span>None · valued at a market price (would be 3.0% if theoretically valued; Table 4, [3,5))</span>
                ),
              ],
              ["Applied haircut", <b>{pct(v.appliedHaircut)}</b>, "strong"],
              ["On-chain collateral factor", `${(1 - v.appliedHaircut).toFixed(4)} = 1 − haircut (Blend reserve c_factor)`],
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
          <table className="table compact" aria-label={`Category ${ROMAN[sched.category]} haircut schedule, CQS ${sched.cqsGroup}`}>
            <caption>
              Category {ROMAN[sched.category]} · CQS {sched.cqsGroup} · haircut %, {sched.source.id}
            </caption>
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
              {(sched.rows as [string, number, number][]).slice(0, 5).map(([b, f, z]) => (
                <tr key={b} className={b === sched.bucket ? "hit" : ""}>
                  <td className="mono">{b}</td>
                  <td className="r mono">{f.toFixed(1)}</td>
                  <td className="r mono">{z.toFixed(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="fine">
            Source:{" "}
            <a href={sched.source.url} target="_blank" rel="noreferrer">
              {sched.source.title}
            </a>
            . The schedule in ECB/2026/27 applies from 30 Nov 2026 and is selected automatically by valuation date (this bucket is 2.5% in both). Markdowns:{" "}
            <a href={v.sources.markdown.url} target="_blank" rel="noreferrer">
              {v.sources.markdown.id}
            </a>
            . Cross-checked daily against the{" "}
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
            {`P_t = Σ CF_i·exp(−(r_t(τ_i) + s)·τ_i)   (the note's cash flows at fixed τ_i, s = ${(v.quote.model.spread * 1e4).toFixed(1)} bp)
r_w = ln(P_t / P_{t−1})   weekly, constant maturity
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
  const q = v.quote;
  const mk = q.market;
  return (
    <Panel title="Market data" className="wide" meta={<span>Quote {q.quoteDate} · {q.source}</span>}>
      <div className="cols">
        <div>
          <h3>
            {inst.shortName} <span className="mono">{inst.isin}</span>, model clean price per 100 since pricing
          </h3>
          <Chart points={v.pricePath} />
          <KV
            rows={[
              ["Valuation method", q.method === "market" ? <Status tone="ok">Market price</Status> : <Status tone="warn">Theoretical, markdown applied</Status>],
              ["Clean price", mk ? `${q.clean.toFixed(3)} · last ${mk.venue}, ${mk.at.slice(0, 16).replace("T", " ")} UTC` : q.clean.toFixed(3)],
              ["Bid / ask", mk?.bid && mk?.ask ? `${mk.bid.toFixed(3)} / ${mk.ask.toFixed(3)}` : "n/a"],
              ["Accrued interest", `${q.accrued.toFixed(4)} (since ${inst.issueDate}, ${inst.coupon.dayCount})`],
              ["Dirty price (valuation basis)", <b>{q.dirty.toFixed(4)}</b>, "strong"],
              ["Yield to maturity (ICMA)", pct(q.ytm, 3)],
              ["Modified duration", `${q.modified.toFixed(2)} years`],
              ["Spread to ECB AAA curve", `${(q.model.spread * 1e4).toFixed(1)} bp (continuous)`],
              ["Primary pricing", `${inst.pricingDate} · EUR ${amt(inst.volumeEurMn / 1000, 0)} bn, book EUR ${amt(inst.orderBookEurMn / 1000, 1)} bn`],
            ]}
          />
          {q.method !== "market" && <Note tone="info">{v.markdown.note}</Note>}
        </div>
        <div>
          {mk && (
            <table className="table compact">
              <caption>Exchange prices (clean, per 100)</caption>
              <thead>
                <tr>
                  <th scope="col">Venue</th>
                  <th scope="col" className="r">
                    Last
                  </th>
                  <th scope="col" className="r">
                    Bid
                  </th>
                  <th scope="col" className="r">
                    Ask
                  </th>
                  <th scope="col">Time (UTC)</th>
                </tr>
              </thead>
              <tbody>
                {mk.venues.map((x: any) => (
                  <tr key={x.venue} className={x.venue === mk.venue ? "hit" : ""}>
                    <td>{x.venue}</td>
                    <td className="r mono">{x.last.toFixed(3)}</td>
                    <td className="r mono">{x.bid ? x.bid.toFixed(3) : "n/a"}</td>
                    <td className="r mono">{x.ask ? x.ask.toFixed(3) : "n/a"}</td>
                    <td className="mono nowrap">{x.at.slice(5, 16).replace("T", " ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <table className="table compact">
            <caption>Remaining cash flows per 100 and ECB AAA spot rate</caption>
            <thead>
              <tr>
                <th scope="col">Date</th>
                <th scope="col" className="r">
                  Cash flow
                </th>
                <th scope="col" className="r">
                  AAA spot (cont.)
                </th>
              </tr>
            </thead>
            <tbody>
              {q.cashFlows.map((f: any) => (
                <tr key={f.date}>
                  <td className="mono">{f.date}</td>
                  <td className="r mono">{f.amount.toFixed(4)}</td>
                  <td className="r mono">{rateAt(q.curve, f.t).toFixed(3)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="fine">
            Sources: prices{" "}
            <a href={v.sources.quote.url} target="_blank" rel="noreferrer">
              {v.sources.quote.title}
            </a>
            ; curve{" "}
            <a href={v.sources.curve.url} target="_blank" rel="noreferrer">
              {v.sources.curve.title}
            </a>{" "}
            ({q.curveDate}); issue{" "}
            <a href={v.sources.issuer.url} target="_blank" rel="noreferrer">
              {v.sources.issuer.title}
            </a>
            ; FX{" "}
            <a href={v.sources.fx.url} target="_blank" rel="noreferrer">
              {v.sources.fx.title}
            </a>
            {v.fx?.usdPerEur ? ` (EUR/USD ${v.fx.usdPerEur} on ${v.fx.date})` : ""}. The first coupon (8 Apr 2027) is short and paid pro rata.
          </p>
        </div>
      </div>
    </Panel>
  );
}

function Infrastructure({ v }: { v: any }) {
  const mlf = v?.rates?.marginalLending;
  const rows: [string, React.ReactNode, React.ReactNode][] = [
    [
      "Issuance and register",
      <>
        Issued on {inst.infrastructure.register}. CSD: {inst.infrastructure.csd}. Investors can also hold the note in ordinary CBF securities accounts, with no DLT access
        needed.
      </>,
      <>{BILL} Stellar asset issued by the demo registrar account: holders must be admitted (authorisation required), clawback enabled.</>,
    ],
    [
      "Issuing and paying agent",
      <>{inst.infrastructure.agent}: primary settlement, annual coupon on 8 April, redemption at maturity.</>,
      <>Not simulated. Coupons accrue in the price only.</>,
    ],
    [
      "Buying the note",
      <>
        Bank A buys from a dealer (primary syndicate: {inst.infrastructure.leads}; secondary: OTC and exchanges, listed in Luxembourg) for its liquidity buffer.
      </>,
      <>The dealer quotes the last exchange price + accrued interest.</>,
    ],
    [
      "Settlement (DvP)",
      <>
        Delivery versus payment in central bank money, through the CSD (CBF on T2S) or, for DLT settlement, through the Eurosystem&apos;s Pontes, with the cash leg final in T2.
        Both legs settle or neither. Market cycle T+2 (T+1 in the EU from 11 Oct 2027).
      </>,
      <>One Stellar transaction with both legs, all or nothing, final when the ledger closes (about 5 s).</>,
    ],
    [
      "Cash leg",
      <>
        Central bank money: Bank A&apos;s main cash account in T2. On DLT platforms, Pontes cash tokens are funded from T2 and defunded at the end of the day.
      </>,
      <>
        A euro token (code {CASH}) issued by a simulated national central bank. It stands in for Bank A&apos;s T2 balance.
      </>,
    ],
    [
      "Pledging to the central bank",
      <>
        Bank A moves the note to its collateral pool with its national central bank in ECMS. ECMS values it daily (previous business day&apos;s price incl. accrued interest),
        applies the haircut, and sets the credit line in T2. Margin call beyond 0.5% leeway.
      </>,
      <>
        <code>supply</code> into the pool through Bank A&apos;s controller. The oracle publishes the dirty price; collateral factor = 1 − haircut.
      </>,
    ],
    [
      "Intraday credit",
      <>
        Free of charge, up to the collateral value after haircut. Not repaid at the end of the day: automatic overnight recourse to the marginal lending facility
        {mlf ? ` (${mlf.rate.toFixed(2)}% since ${mlf.since})` : ""}.
      </>,
      <>Blend V2 pool funded by the simulated central bank. Blend&apos;s minimum rate (0.01%) applies; overnight conversion is not simulated.</>,
    ],
    [
      "The payment",
      <>T2 credit transfer to Bank B, final on settlement. Released in Bank A&apos;s payment system after four-eyes authorisation.</>,
      <>The contract draws credit and pays Bank B in one transaction, only after the Head of Treasury has authorised the exact payment.</>,
    ],
    [
      "End of day",
      <>Incoming payments from other banks repay the intraday credit. The collateral stays in the pool for tomorrow or is withdrawn.</>,
      <>Incoming payments are a transfer from the simulated central bank; then repay and withdraw.</>,
    ],
  ];
  return (
    <Panel title="Settlement and infrastructure" className="wide" meta="Who does what, in production and in this sandbox">
      <div className="scroll">
        <table className="table infra">
          <thead>
            <tr>
              <th scope="col">Function</th>
              <th scope="col">Production · Bank A, a Eurosystem counterparty</th>
              <th scope="col">This sandbox · Stellar testnet</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([f, a, b]) => (
              <tr key={f}>
                <th scope="row">{f}</th>
                <td>{a}</td>
                <td>{b}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>Why central bank money for the cash leg</h3>
      <table className="table compact">
        <tbody>
          <tr className="hit">
            <th scope="row">Central bank money (T2; Pontes for DLT assets since 21 Sep 2026)</th>
            <td>
              Used here. It is what a bank borrows from the Eurosystem, and the standard for wholesale DvP; this note settled in it at issue. Only banks with a T2 account
              have access.
            </td>
          </tr>
          <tr>
            <th scope="row">Bank-issued tokens (tokenised deposits; MiCA e-money tokens such as SG-FORGE EURCV, available on Stellar)</th>
            <td>Commercial bank money on public networks: for a bank&apos;s clients paying on-chain, not for borrowing from the central bank.</td>
          </tr>
          <tr>
            <th scope="row">Circle EURC (MiCA e-money token)</th>
            <td>Issued by an e-money institution; the most liquid euro token on public chains, used mostly in digital-asset markets.</td>
          </tr>
        </tbody>
      </table>
      <p className="fine">
        Only banks can borrow from the Eurosystem; a company would borrow from its bank. Sources:{" "}
        <a href={inst.sources.press.url} target="_blank" rel="noreferrer">
          {inst.sources.press.title}
        </a>
        ;{" "}
        <a href="https://www.ecb.europa.eu/paym/target/pontes/html/index.en.html" target="_blank" rel="noreferrer">
          ECB, Pontes
        </a>
        {v?.sources?.rates && (
          <>
            ;{" "}
            <a href={v.sources.rates.url} target="_blank" rel="noreferrer">
              {v.sources.rates.title}
            </a>
          </>
        )}
        .
      </p>
    </Panel>
  );
}

type Done = { buy: boolean; lock: boolean; pay: boolean; repay: boolean };
const EVENTS: Record<string, (e: Entry) => FlowRow> = {
  buy: (e) => ({
    key: "",
    title: "Bought the bond · DvP, one transaction",
    legs: [
      { from: "dealer", to: "bankA", kind: "bond", label: `${money(e.units ?? 0)} nominal` },
      { from: "bankA", to: "dealer", kind: "cash", label: money(e.value ?? 0) },
    ],
  }),
  lock: (e) => ({
    key: "",
    title: "Pledged to the central bank",
    legs: [
      { from: "bankA", to: "cb", kind: "bond", label: "ESM note" },
      { from: "cb", to: "bankA", kind: "line", label: `credit line ${money(e.value ?? 0)}` },
    ],
  }),
  execute: (e) => ({
    key: "",
    title: "Paid Bank B · two signatures · one transaction",
    legs: [
      { from: "cb", to: "bankA", kind: "cash", label: `credit ${money(e.value ?? 0)}` },
      { from: "bankA", to: "bankB", kind: "cash", label: money(e.value ?? 0) },
    ],
  }),
  inflow: (e) => ({ key: "", title: "Afternoon: incoming payments", legs: [{ from: "bankB", to: "bankA", kind: "cash", label: money(e.value ?? 0) }] }),
  repay: (e) => ({ key: "", title: "Repaid the intraday credit", legs: [{ from: "bankA", to: "cb", kind: "cash", label: money(e.value ?? 0) }] }),
  unlock: () => ({ key: "", title: "Bond released", legs: [{ from: "cb", to: "bankA", kind: "bond", label: "ESM note" }] }),
  sell: (e) => ({
    key: "",
    title: "Sold the bond · DvP",
    legs: [
      { from: "bankA", to: "dealer", kind: "bond", label: `${money(e.units ?? 0)} nominal` },
      { from: "dealer", to: "bankA", kind: "cash", label: money(e.value ?? 0) },
    ],
  }),
};
/** Steps still to do, as faint planned rows. `s` null = nothing done yet. */
function planRows(state: { done: Done; debt: boolean; locked: boolean } | null): FlowRow[] {
  const d = state?.done;
  const out: FlowRow[] = [];
  if (!d?.buy) out.push(PLAN.buy);
  if (!d?.lock) out.push(PLAN.lock);
  if (!d?.pay) out.push(PLAN.pay);
  if (!d?.repay) {
    const legs = PLAN.repay.legs.filter((l) => (l.kind === "cash" ? !state || state.debt || !d?.pay : !state || state.locked || !d?.lock));
    if (legs.length) out.push({ ...PLAN.repay, legs });
  }
  return out;
}
function eventRows(activity: Entry[]): FlowRow[] {
  const now = Date.now();
  return [...activity]
    .reverse()
    .filter((e) => e.id && EVENTS[e.id])
    .slice(-10)
    .map((e) => ({ ...EVENTS[e.id!](e), key: `${e.id}-${e.at}`, hash: e.hash, fresh: now - e.at < 15000 }));
}

type Result = { hash?: string; detail?: string; value?: number; units?: number } | void;
type Act = (id: string, label: string, signer: string, fn: () => Promise<Result>) => Promise<boolean>;
const available = (s: Snapshot) => Math.max(0, s.limit - num(s.debt) / s.lFactor) * s.lFactor;
const doneOf = (s: Snapshot, saved: Saved): Done => {
  const walletT = s.wallet?.bill ?? 0n;
  return {
    buy: walletT > 0n || s.locked > 0n || saved.paidOnce,
    lock: s.locked > 0n || saved.paidOnce,
    pay: saved.paidOnce,
    repay: saved.paidOnce && s.debt === 0n && s.locked === 0n,
  };
};

function Workflow({ s, saved, setSaved, act, busy, error }: { s: Snapshot; saved: Saved; setSaved: (f: (x: Saved) => Saved) => void; act: Act; busy: string | null; error: { id: string; msg: string } | null }) {
  const w = saved.wallets!,
    c = saved.controller!;
  const cash = num(s.wallet?.cash ?? 0n);
  const walletT = s.wallet?.bill ?? 0n;
  const p = saved.payment;
  const done = doneOf(s, saved);
  const current = !done.buy ? "buy" : !done.lock ? "lock" : !done.pay ? "pay" : "repay";
  const [open, setOpen] = useState<string>(current);
  const prev = useRef(current);
  useEffect(() => {
    if (prev.current !== current && current !== "repay") setOpen(current);
    prev.current = current;
  }, [current]);
  const [buyAmt, setBuyAmt] = useState(() => String(Math.min(8_000_000, Math.floor(cash))));
  const [payAmt, setPayAmt] = useState("5000000");
  const [another, setAnother] = useState(false);
  const drafting = !p || (p.status === "paid" && another);
  const paid = p?.status === "paid" && !another;
  const err = (id: string) => (error && error.id === id ? <Note tone="bad">{error.msg}</Note> : null);
  const buyN = Number(buyAmt || 0),
    payN = Number(payAmt || 0);
  const avail = available(s);
  const pAmt = p ? Number(p.amount) / 1e7 : 0;
  const price = s.price.bill || 1;
  // Latest on-chain transaction of each action, shown as a small "(tx …)" link after the step text.
  const TxRef = ({ ids }: { ids: [string, string?][] }) => {
    const refs = ids.map(([id, label]) => ({ label, e: saved.activity.find((x) => x.id === id && x.hash) })).filter((r) => r.e);
    if (!refs.length) return null;
    return (
      <span className="txref">
        {" ("}
        {refs.map((r, i) => (
          <span key={r.e!.hash}>
            {i > 0 && " · "}
            {r.label ? `${r.label} ` : ""}tx{" "}
            <a href={txUrl(r.e!.hash!)} target="_blank" rel="noreferrer">
              {r.e!.hash!.slice(0, 6)}
            </a>
          </span>
        ))}
        {")"}
      </span>
    );
  };
  const short4 = cash < num(s.debt) * 1.002;
  const next = s.debt > 0n ? (short4 ? "inflow" : "repay") : s.locked > 0n ? "unlock" : null;

  const steps = [
    { id: "buy", n: 1, title: "Buy the bond", status: done.buy ? `${money(num(walletT + s.locked))} nominal` : "DvP" },
    { id: "lock", n: 2, title: "Pledge to the central bank", status: s.locked > 0n ? `credit line ${money(s.limit)}` : done.lock ? "released" : "ECMS" },
    { id: "pay", n: 3, title: "Pay Bank B", status: saved.paidOnce ? "paid" : p?.status === "approved" ? "authorised" : p?.status === "requested" ? "awaiting 2nd signature" : "intraday credit" },
    { id: "repay", n: 4, title: "End of day", status: done.repay ? "closed" : s.debt > 0n ? "credit open" : "repay" },
  ];

  const bodies: Record<string, React.ReactNode> = {
    buy: (
      <>
        <p className="task-lede">
          Buy the ESM&apos;s tokenised bond from a dealer. <b>Delivery versus payment:</b> bond and cash change hands in one transaction, or not at all.
          {done.buy && <TxRef ids={[["buy"]]} />}
        </p>
        <Field label="Amount" value={buyAmt} onChange={setBuyAmt} unit="EUR" presets={[["2m", "2000000"], ["5m", "5000000"], ["8m", "8000000"]]} />
        <p className="calc">
          You receive <b>{money(buyN / price)}</b> nominal
        </p>
        <div className="actions">
          <Btn
            busy={busy === "buy"}
            disabled={!!busy || !(buyN > 0) || buyN > cash}
            onClick={() =>
              act("buy", "Bond bought (DvP)", "Bank A + dealer", async () => {
                const r = await V.trade(m, w, api, "buy", buyAmt);
                return { hash: r.hash, value: Number(r.quote.cash) / 1e7, units: Number(r.quote.units) / 1e7 };
              })
            }
          >
            Buy · DvP
          </Btn>
          {buyN > cash && <span className="hint">More than your {money(cash)} balance.</span>}
        </div>
        {err("buy")}
      </>
    ),
    lock: (
      <>
        <p className="task-lede">
          Pledge the bond to the central bank. Your credit line is its market value minus the <b>{pct(1 - s.cFactor, 1)} ECB haircut</b>.
          {done.lock && <TxRef ids={[["lock"]]} />}
        </p>
        <p className="calc">
          Credit line <b>{money(num(walletT) * price * s.cFactor)}</b>
        </p>
        <div className="actions">
          <Btn
            busy={busy === "lock"}
            disabled={!!busy || walletT === 0n}
            onClick={() =>
              act("lock", "Bond pledged to the central bank", "Bank A", async () => {
                const r = await V.lock(m, w, c, walletT);
                return { hash: r.hash, units: num(walletT), value: num(walletT) * price * s.cFactor };
              })
            }
          >
            Pledge
          </Btn>
          {walletT === 0n && <span className="hint">Buy the bond first.</span>}
        </div>
        {err("lock")}
      </>
    ),
    pay: (
      <>
        <p className="task-lede">
          Pay Bank B. Your own balance is {money(cash)}, so the payment is funded by <b>intraday credit</b>. It needs two signatures.
          {saved.paidOnce && (
            <TxRef
              ids={[
                ["approve", "authorised"],
                ["execute", "paid"],
              ]}
            />
          )}
        </p>
        {drafting && (
          <>
            <Field label="Amount" value={payAmt} onChange={setPayAmt} unit="EUR" presets={[["1m", "1000000"], ["5m", "5000000"]]} />
            <div className="actions">
              <Btn
                disabled={!!busy || !(payN > 0) || payN > avail || s.locked === 0n}
                onClick={() =>
                  act("pay", "Payment entered", "Liquidity desk", async () => {
                    const draft = await V.newPayment(m, w, c, V.toUnits(payAmt));
                    setSaved((x) => ({ ...x, payment: { ...draft, status: "requested" } }));
                    setAnother(false);
                    return { value: payN };
                  })
                }
              >
                Enter payment
              </Btn>
              {payN > avail && <span className="hint">Above your credit line of {money(avail)}.</span>}
            </div>
          </>
        )}
        {p && !drafting && (
          <ol className="signoff">
            <li className="done">
              <span>Liquidity desk</span> entered {money(pAmt)}
            </li>
            <li className={paid || p.status === "approved" ? "done" : "now"}>
              <span>Head of Treasury</span> authorises
            </li>
            <li className={paid ? "done" : p.status === "approved" ? "now" : ""}>
              <span>Liquidity desk</span> releases: credit and payment in one transaction
            </li>
          </ol>
        )}
        {p?.status === "requested" && (
          <div className="actions">
            <Btn
              busy={busy === "approve"}
              disabled={!!busy || pAmt > avail}
              onClick={() =>
                act("approve", "Payment authorised", "Head of Treasury", async () => {
                  const r = await V.approvePayment(m, w, c, p);
                  setSaved((x) => ({ ...x, payment: x.payment && { ...x.payment, status: "approved" } }));
                  return { hash: r.hash, value: pAmt };
                })
              }
            >
              Authorise (Head of Treasury)
            </Btn>
            <Btn kind="ghost" disabled={!!busy} onClick={() => setSaved((x) => ({ ...x, payment: null }))}>
              Cancel
            </Btn>
          </div>
        )}
        {p?.status === "approved" && (
          <div className="actions">
            <Btn
              busy={busy === "execute"}
              disabled={!!busy}
              onClick={() =>
                act("execute", "Payment settled", "Liquidity desk", async () => {
                  const r = await V.executePayment(m, w, c, p);
                  setSaved((x) => ({ ...x, payment: x.payment && { ...x.payment, status: "paid" }, paidOnce: true }));
                  return { hash: r.hash, value: pAmt };
                })
              }
            >
              Release payment
            </Btn>
          </div>
        )}
        {paid && p && (
          <Note tone="ok">
            <b>Bank B received {money(pAmt)}.</b> Funded by intraday credit; the bond stays pledged.
            <div className="actions">
              {s.debt > 0n && (
                <button type="button" className="btn secondary small" onClick={() => setOpen("repay")}>
                  Go to end of day
                </button>
              )}
              <button type="button" className="btn ghost small" onClick={() => setAnother(true)}>
                Another payment
              </button>
            </div>
          </Note>
        )}
        {err("pay")}
        {err("approve")}
        {err("execute")}
      </>
    ),
    repay: (
      <>
        {next ? (
          <p className="task-lede">
            {next === "inflow" && <>Afternoon: your incoming payments arrive.</>}
            {next === "repay" && (
              <>
                Repay the <b>{money(num(s.debt))}</b> intraday credit before the end of the day.
              </>
            )}
            {next === "unlock" && <>Credit repaid. Take the bond back from the central bank.</>}
            {next === "repay" && <TxRef ids={[["inflow", "incoming"]]} />}
            {next === "unlock" && (
              <TxRef
                ids={[
                  ["inflow", "incoming"],
                  ["repay", "repaid"],
                ]}
              />
            )}
          </p>
        ) : (
          <Note tone="ok">
            <b>Day closed.</b> Credit repaid, bond back in your account. Run it again from step 1 or 3.
            <TxRef
              ids={[
                ["inflow", "incoming"],
                ["repay", "repaid"],
                ["unlock", "released"],
                ["sell", "sold"],
              ]}
            />
          </Note>
        )}
        <div className="actions">
          {next === "inflow" && (
            <Btn
              busy={busy === "inflow"}
              disabled={!!busy}
              onClick={() =>
                act("inflow", "Incoming payments", "Other banks (simulated)", async () => {
                  const due = Math.ceil(Math.max(pAmt, num(s.debt) * 1.002 - cash));
                  const r = await api("inflow", { business: V.kp(w.business).publicKey(), amount: String(due) });
                  return { hash: r.hash, value: due };
                })
              }
            >
              Receive incoming payments
            </Btn>
          )}
          {next === "repay" && (
            <Btn
              busy={busy === "repay"}
              disabled={!!busy}
              onClick={() =>
                act("repay", "Intraday credit repaid", "Bank A", async () => {
                  const r = await V.repayAll(m, w, c);
                  return { hash: r.hash, value: num(s.debt) };
                })
              }
            >
              Repay credit
            </Btn>
          )}
          {next === "unlock" && (
            <Btn
              busy={busy === "unlock"}
              disabled={!!busy}
              onClick={() =>
                act("unlock", "Bond released", "Bank A", async () => {
                  const r = await V.unlock(m, w, c, s.locked + 10_000_000n);
                  return { hash: r.hash, units: num(s.locked) };
                })
              }
            >
              Take the bond back
            </Btn>
          )}
          {!next && walletT > 0n && (
            <Btn
              kind="ghost"
              busy={busy === "sell"}
              disabled={!!busy}
              onClick={() =>
                act("sell", "Bond sold (DvP)", "Bank A + dealer", async () => {
                  const r = await V.trade(m, w, api, "sell", (Math.floor(num(walletT) * 1e7) / 1e7).toFixed(7));
                  return { hash: r.hash, value: Number(r.quote.cash) / 1e7, units: num(walletT) };
                })
              }
            >
              Sell the bond (DvP)
            </Btn>
          )}
        </div>
        {err("inflow")}
        {err("repay")}
        {err("unlock")}
        {err("sell")}
      </>
    ),
  };

  return (
    <section className="steps" aria-label="Steps">
      {steps.map((st) => {
        const isDone = done[st.id as keyof Done];
        const isOpen = open === st.id;
        return (
          <div key={st.id} className={`step ${isOpen ? "open" : ""} ${isDone ? "done" : ""} ${current === st.id ? "current" : ""}`}>
            <button type="button" className="step-head" onClick={() => setOpen(st.id)} aria-expanded={isOpen}>
              <span className="n">{isDone ? <Check /> : st.n}</span>
              <b>{st.title}</b>
              <small>{st.status}</small>
            </button>
            {isOpen && <div className="step-body">{bodies[st.id]}</div>}
          </div>
        );
      })}
    </section>
  );
}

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
        .then(setVal)
        .catch(() => {});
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
      setSaved(() => ({ ...empty, wallets, controller, activity: [{ id: "open", label: "Account opened", signer: "System", at: Date.now() }] }));
    } catch (e: any) {
      setSetupError(e.message ?? String(e));
    }
  };
  const act: Act = async (id, label, signer, fn) => {
    setBusy(id);
    setError(null);
    try {
      const r = (await fn()) || {};
      setSaved((x) => ({ ...x, activity: [{ id, label, signer, detail: r.detail, hash: r.hash, value: r.value, units: r.units, at: Date.now() }, ...x.activity].slice(0, 50) }));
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
    if (!confirm("Start again with a new Bank A? Existing testnet records remain on chain.")) return;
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

  let rows: FlowRow[] = [],
    head: Record<string, string> = {};
  if (snap) {
    const done = doneOf(snap, saved);
    rows = [...eventRows(saved.activity), ...planRows({ done, debt: snap.debt > 0n, locked: snap.locked > 0n })];
    if (!rows.length) rows = planRows(null); // nothing recorded yet (or an older session): show the four steps
    const paidB = saved.activity.filter((e) => e.id === "execute").reduce((a, e) => a + (e.value ?? 0), 0);
    head = {
      bankA: `cash ${money(num(snap.wallet?.cash ?? 0n))} · bond ${money(num(snap.wallet?.bill ?? 0n))}`,
      cb: snap.locked > 0n ? `credit ${money(num(snap.debt))} of ${money(snap.limit)}` : "ECMS · T2",
      bankB: paidB > 0 ? `received ${money(paidB)}` : "payee",
    };
  }

  return (
    <div className="app">
      <TopBar wallets={saved.wallets} onReset={reset} />
      {!onboarded && <Landing onStart={start} steps={setupSteps} error={setupError} started={started} />}
      {onboarded && !snap && (
        <main className="loading">
          <Spinner /> Loading Bank A from Stellar
        </main>
      )}
      {onboarded && snap && (
        <main className="console">
          <div className="duo">
            <Workflow s={snap} saved={saved} setSaved={setSaved} act={act} busy={busy} error={error} />
            <section className="stage">
              <Flow rows={rows} head={head} txUrl={txUrl} />
            </section>
          </div>
          <details className="more">
            <summary>For specialists: valuation, ECMS haircut, settlement chain</summary>
            <div className="more-body">
              <Statement s={snap} v={val} />
              <Haircut v={val} />
              <Market v={val} />
              <Infrastructure v={val} />
            </div>
          </details>
        </main>
      )}
      <footer className="foot">
        <p>
          Testnet sandbox. The bond token mirrors ESM note {inst.isin} at real market prices and ECB haircuts; the central bank, its money and its credit facility are
          simulated. No real value.
        </p>
      </footer>
    </div>
  );
}
