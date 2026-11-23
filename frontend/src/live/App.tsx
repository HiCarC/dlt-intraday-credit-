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
  { id: "fund", label: "Create participant accounts", detail: "Keys for Bank A's liquidity desk and Head of Treasury, generated in this browser; funded with testnet XLM" },
  { id: "trust", label: "Open securities and cash accounts", detail: `Holdings for ${BILL} (securities) and ${CASH} (central bank money)` },
  { id: "deploy", label: "Deploy collateral controller", detail: "Bank A's own contract instance, bound to the central bank credit pool" },
  { id: "kyc", label: "Admission and opening balance", detail: `Registrar admits Bank A as holder of ${BILL}; T2 balance of EUR 10,000,000.00` },
  { id: "route", label: "Intraday credit line activated", detail: "Head of Treasury enables use of the central bank credit line for 30 days" },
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
// Contract calls for the open step, followed by the transaction ledger. Open by default.
function OnChain({ children, items }: { children: React.ReactNode; items: Entry[] }) {
  return (
    <details className="onchain" open>
      <summary>Contract calls and transaction ledger</summary>
      <div>
        <p>{children}</p>
        <LedgerTable items={items} />
      </div>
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
        <span className="product">Intraday liquidity · Eurosystem collateral · digital bonds</span>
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
              Liquidity desk <span className="mono hide-sm">{short(a.t)}</span>
            </a>
            <a className="who" href={acctUrl(a.c)} target="_blank" rel="noreferrer" title={a.c}>
              Head of Treasury <span className="mono hide-sm">{short(a.c)}</span>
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
        <h1>Fund a large payment with central bank credit against a tokenised bond, without selling it.</h1>
        <p className="lede">
          Bank A must settle a EUR 5 million payment in T2 this morning, but its incoming payments only arrive in the afternoon. It holds the ESM&apos;s digitally native
          3.375% 2030 note, a Eurosystem-eligible bond issued on DLT, bought delivery versus payment. It pledges the note to its national central bank through ECMS and
          receives intraday credit in central bank money: market value × (1 − ECMS haircut). It settles the payment and repays when the inflows arrive. Every payment needs
          two signatures (four-eyes): the liquidity desk and the Head of Treasury.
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
              <span><b>Buy collateral (DvP).</b> Add the note to the liquidity buffer against central bank money. Delivery and payment settle together, or not at all.</span>
            </li>
            <li>
              <span><b>Pledge to the central bank.</b> The note enters the ECMS collateral pool; intraday credit line = market value (incl. accrued interest) × (1 − haircut).</span>
            </li>
            <li>
              <span><b>Settle the payment.</b> The liquidity desk enters it, the Head of Treasury authorises it, and the contract draws intraday credit and pays Bank B atomically.</span>
            </li>
            <li>
              <span><b>End of day.</b> Incoming payments arrive; repay the intraday credit and release the collateral.</span>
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
              ["Collateral", inst.name],
              ["ISIN", <span className="mono">{inst.isin}</span>],
              ["Issuer", `${inst.issuer}, AAA / Aaa`],
              ["Coupon", `${inst.coupon.rate.toFixed(3)}% annual, ${inst.coupon.dayCount}`],
              ["Maturity", inst.maturityDate],
              ["Issue", `EUR ${amt(inst.volumeEurMn / 1000, 0)} bn on ${inst.infrastructure.register}, settled via Pontes`],
              ["Price", v?.quote?.clean !== undefined ? `${v.quote.clean.toFixed(3)} clean + ${v.quote.accrued.toFixed(3)} accrued (${v.quote.source}, ${v.quote.quoteDate})` : "—"],
              ["Haircut", h !== undefined ? `${pct(h)} · ECMS category II, CQS 1, [3,5) years, fixed coupon` : "—"],
              ["ECB eligible list", v?.eligibility?.listed ? `Listed ${v.eligibility.listDate} · haircut ${pct(v.eligibility.haircut)}` : v ? "—" : "…"],
              ["Cash leg", "Central bank money (T2); simulated on testnet"],
              [
                "Credit",
                `Intraday credit from the national central bank, free of charge${v?.rates?.marginalLending ? `; unpaid at end of day → marginal lending facility ${v.rates.marginalLending.rate.toFixed(2)}%` : ""}`,
              ],
              ["Controls", "Four-eyes release per payment, registrar allowlist"],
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
    <Panel title="ECMS collateral pool statement" meta={<span className="mono">{utcNow()}</span>}>
      <KV
        rows={[
          ["Instrument", <span>{inst.shortName} · <span className="mono">{inst.isin}</span></span>],
          ["Nominal pledged", `EUR ${amt(face)}`],
          ["Price incl. accrued (on-chain oracle)", `${per100(s.price.bill)} per 100`],
          ["Collateral value before haircut", eur(cv)],
          [
            "Valuation markdown",
            v ? (v.markdown.theoretical > 0 ? `${pct(v.markdown.theoretical, 1)} (theoretical price), included in the oracle price` : `${pct(0)} (market price)`) : "—",
          ],
          ["Haircut (H)", <span>{pct(h)} {v && (matches ? <Status tone="ok">ECMS</Status> : <Status tone="warn">Check</Status>)}</span>],
          ["Collateral value after haircut", <b>{eur(cvah)}</b>, "strong"],
          ["Intraday credit used", eur(credit)],
          ["Unused credit line", <b>{eur(Math.max(0, cvah - credit / s.lFactor))}</b>, "strong"],
          ["Coverage ratio", coverage === null ? "—" : coverage > 99 ? "> 9,900%" : pct(coverage, 1)],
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

// ---------- haircut determination ----------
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
              ["Bid / ask", mk?.bid && mk?.ask ? `${mk.bid.toFixed(3)} / ${mk.ask.toFixed(3)}` : "—"],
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
                    <td className="r mono">{x.bid ? x.bid.toFixed(3) : "—"}</td>
                    <td className="r mono">{x.ask ? x.ask.toFixed(3) : "—"}</td>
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

// ---------- stress ----------
function Stress({ s, v }: { s: Snapshot; v: any }) {
  const [bp, setBp] = useState(0);
  if (!v) return null;
  const q = v.quote;
  const example = s.locked === 0n || s.debt === 0n;
  const face = example ? 10_000_000 : num(s.locked);
  const factor = (1 - v.markdown.theoretical) * (1 - v.appliedHaircut);
  // Example: a fully drawn line (97% of collateral value after haircut).
  const credit = example ? Math.round(10_000_000 * (q.dirty / 100) * factor * 0.97) : num(s.debt);
  // Reprice the note's cash flows with every spot rate shifted by `shift` bp (dirty, per 1.00).
  const dirtyAt = (shift: number) =>
    q.cashFlows.reduce((a: number, f: any) => a + f.amount * Math.exp(-(rateAt(q.curve, f.t) / 100 + q.model.spread + shift / 1e4) * f.t), 0) / 100;
  const scale = q.dirty / 100 / dirtyAt(0); // anchor the model to today's valuation price
  const price = dirtyAt(bp) * scale;
  const cvah = face * price * factor;
  const cov = cvah / credit;
  const trigger = (credit * (1 - LEEWAY)) / (face * factor);
  let dStar = Infinity;
  if (dirtyAt(0) * scale <= trigger) dStar = 0;
  else if (dirtyAt(3000) * scale < trigger) {
    let lo = 0,
      hi = 3000;
    for (let i = 0; i < 50; i++) {
      const mid = (lo + hi) / 2;
      if (dirtyAt(mid) * scale > trigger) lo = mid;
      else hi = mid;
    }
    dStar = (lo + hi) / 2;
  }
  return (
    <Panel title="Rate shock" meta={example ? "Example: EUR 10 million nominal, line 97% drawn" : "Current position"}>
      <label className="slider">
        <span>
          Parallel shift in the AAA curve <b className="mono">{bp >= 0 ? `+${bp}` : bp} bp</b>
        </span>
        <input type="range" min={-200} max={1000} step={25} value={bp} onChange={(e) => setBp(Number(e.target.value))} />
      </label>
      <KV
        rows={[
          ["Dirty price per 100", (price * 100).toFixed(3)],
          ["Collateral value after haircut", eur(cvah)],
          ["Intraday credit used", eur(credit)],
          ["Coverage", pct(cov, 1)],
          ["Margin call", cvah < credit * (1 - LEEWAY) ? <Status tone="bad">Yes</Status> : <Status tone="ok">No</Status>],
        ]}
      />
      <p className="fine">
        {dStar <= 0
          ? "The position is below the margin-call trigger."
          : dStar > 1000
            ? `No plausible rate move triggers a margin call at this drawing level (it would take more than +1,000 bp).`
            : `Margin call if yields rise by more than ${amt(dStar, 0)} bp (duration ${q.modified.toFixed(2)}).`}{" "}
        Largest weekly price loss for these cash flows since {v.model.from.slice(0, 4)}: {pct(-v.model.worstWeek, 2)}.
      </p>
    </Panel>
  );
}

// ---------- positions & ledger ----------
function Positions({ s, controller }: { s: Snapshot; controller: string }) {
  const rows: [string, string, string, string, number][] = [
    ["Cash account (T2)", "Central bank money", units(s.wallet?.cash ?? 0n), "1.0000", num(s.wallet?.cash ?? 0n)],
    ["Securities account", `${BILL} ${inst.isin}`, units(s.wallet?.bill ?? 0n), per100(s.price.bill), num(s.wallet?.bill ?? 0n) * s.price.bill],
    ["Pledged to central bank", `${BILL} ${inst.isin}`, units(s.locked), per100(s.price.bill), s.lockedValue],
    ["Intraday credit (central bank)", "Central bank money", units(s.debt), "1.0000", -num(s.debt)],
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
      <p className="fine">
        Credit rate {pct(s.borrowApr)} p.a.: Eurosystem intraday credit is free; {pct(s.borrowApr)} is the Blend pool&apos;s minimum rate. {BILL} quantity is EUR nominal; price is per 100 nominal including accrued interest.
      </p>
    </Panel>
  );
}
function LedgerTable({ items }: { items: Entry[] }) {
  if (items.length === 0) return <p className="muted">Transaction ledger: no entries yet.</p>;
  return (
    <div className="scroll">
      <table className="table compact ledger">
        <caption>Transaction ledger · {items.length} entries</caption>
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
  );
}

// ---------- settlement & infrastructure ----------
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

// ---------- workflow ----------
type Act = (id: string, label: string, signer: string, fn: () => Promise<{ hash?: string; detail?: string } | void>) => Promise<boolean>;
const available = (s: Snapshot) => Math.max(0, s.limit - num(s.debt) / s.lFactor) * s.lFactor;

function Workflow({ s, v, saved, setSaved, act, busy, error }: { s: Snapshot; v: any; saved: Saved; setSaved: (f: (x: Saved) => Saved) => void; act: Act; busy: string | null; error: { id: string; msg: string } | null }) {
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
  const [buyAmt, setBuyAmt] = useState(() => String(Math.min(8_000_000, Math.floor(cash))));
  const [lockAmt, setLockAmt] = useState("");
  const [payAmt, setPayAmt] = useState("5000000");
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
    { id: "buy", n: 1, title: "Buy collateral (DvP)", status: done.buy ? `${units(walletT + s.locked)} nominal held` : "Pending" },
    { id: "lock", n: 2, title: "Pledge to central bank", status: s.locked > 0n ? `${units(s.locked)} nominal pledged` : done.lock ? "Released" : "Pending" },
    { id: "pay", n: 3, title: "Outgoing payment", status: saved.paidOnce ? "Settled" : p?.status === "approved" ? "Authorised" : p?.status === "requested" ? "Awaiting authorisation" : "Pending" },
    { id: "repay", n: 4, title: "End of day", status: done.repay ? "Closed" : s.debt > 0n ? "Intraday credit open" : "Pending" },
  ];

  const bodies: Record<string, React.ReactNode> = {
    buy: (
      <>
        <p className="task-lede">
          Purchase {inst.shortName} <span className="mono">{inst.isin}</span> at {per100(s.price.bill)} per 100 including accrued interest. Settlement is{" "}
          <b>delivery versus payment (DvP)</b>: the securities and cash legs settle together in one transaction, or neither does.
        </p>
        <Field
          label="Consideration (EUR, central bank money)"
          value={buyAmt}
          onChange={setBuyAmt}
          unit={CASH}
          presets={[
            ["2m", "2000000"],
            ["5m", "5000000"],
            ["8m", "8000000"],
            ["Max", String(Math.floor(cash * 100) / 100)],
          ]}
        />
        <table className="table compact dvp" aria-label="Settlement instruction">
          <caption>Settlement instruction · DvP, trade-by-trade (BIS model 1) · intended settlement T+0</caption>
          <thead>
            <tr>
              <th scope="col">Leg</th>
              <th scope="col">From</th>
              <th scope="col">To</th>
              <th scope="col" className="r">
                Amount
              </th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Delivery (securities)</td>
              <td>Selling dealer</td>
              <td>Bank A</td>
              <td className="r mono">
                {amt(buyN / (s.price.bill || 1))} {BILL}
              </td>
            </tr>
            <tr>
              <td>Payment (cash)</td>
              <td>Bank A</td>
              <td>Selling dealer</td>
              <td className="r mono">
                EUR {amt(buyN)}
              </td>
            </tr>
          </tbody>
        </table>
        <KV rows={[["Cash balance after", eur(cash - buyN)]]} />
        <div className="actions">
          <Btn
            busy={busy === "buy"}
            disabled={!!busy || !(buyN > 0) || buyN > cash}
            onClick={() =>
              act("buy", "Collateral purchased (DvP)", "Liquidity desk + Dealer", async () => {
                const r = await V.trade(m, w, api, "buy", buyAmt);
                return { hash: r.hash, detail: `${eur(Number(r.quote.cash) / 1e7)} for ${amt(Number(r.quote.units) / 1e7)} nominal @ ${per100(Number(r.quote.price) / 1e7)}` };
              })
            }
          >
            Execute purchase
          </Btn>
          {buyN > cash && <span className="hint">Exceeds cash balance of {eur(cash)}.</span>}
        </div>
        {err("buy")}
        <OnChain items={saved.activity}>
          DvP as one classic Stellar transaction with two payment operations: cash from Bank A to the dealer, {BILL} from the dealer to Bank A (in this sandbox the dealer is
          the demo registrar account). The dealer pre-signs; Bank A checks both legs against the quote, then co-signs. Stellar applies the
          transaction atomically, so there is no principal risk. {BILL} is permissioned: only allowlisted holders can receive it.
        </OnChain>
      </>
    ),
    lock: (
      <>
        <p className="task-lede">
          Move the note into the collateral pool held with the national central bank. ECMS values it daily at the market price incl. accrued interest, applies the{" "}
          {pct(1 - s.cFactor)} haircut, and sets Bank A&apos;s intraday credit line in T2.
        </p>
        <Field label="Nominal to pledge" value={lockAmt} onChange={setLockAmt} unit="nominal" presets={walletT > 0n ? [["All", String(Math.floor(num(walletT) * 100) / 100)]] : []} />
        <KV
          rows={[
            ["Market value", eur(lockN * s.price.bill)],
            [`Haircut ${pct(1 - s.cFactor)}`, `(${amt(lockN * s.price.bill * (1 - s.cFactor))})`],
            ["Intraday credit line added", <b>{eur(lockN * s.price.bill * s.cFactor)}</b>, "strong"],
          ]}
        />
        <div className="actions">
          <Btn
            busy={busy === "lock"}
            disabled={!!busy || !(lockN > 0) || lockN > num(walletT) + 0.01}
            onClick={() =>
              act("lock", "Collateral pledged to central bank", "Liquidity desk", async () => {
                const wanted = V.toUnits(lockAmt);
                const amount = wanted >= walletT - 100_000n ? walletT : wanted;
                const r = await V.lock(m, w, c, amount);
                setLockAmt("");
                return { hash: r.hash, detail: `${units(amount)} nominal` };
              })
            }
          >
            Pledge to central bank
          </Btn>
          {walletT === 0n && <span className="hint">No {BILL} in wallet. Complete step 1 first.</span>}
        </div>
        {err("lock")}
        <OnChain items={saved.activity}>
          <code>controller.supply(amount)</code> moves {BILL} from Bank A to its controller, which supplies it as collateral to the Blend V2 pool that stands in for the central
          bank&apos;s credit facility (<code>submit</code>, request type 2). Requires the credit line activated by the Head of Treasury.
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
                {m.supplier.name}, payee&apos;s bank (T2 participant){" "}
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
              <td>Intraday credit in central bank money, drawn and paid in the same transaction</td>
            </tr>
          </tbody>
        </table>
        {drafting && (
          <>
            <Field
              label="Amount (EUR)"
              value={payAmt}
              onChange={setPayAmt}
              unit={CASH}
              presets={[
                ["1m", "1000000"],
                ["5m", "5000000"],
                ["Max", String(Math.floor(avail * 0.99))],
              ]}
            />
            <div className="actions">
              <Btn
                disabled={!!busy || !(payN > 0) || payN > avail || s.locked === 0n}
                onClick={() =>
                  act("pay", "Payment entered", "Liquidity desk", async () => {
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
            <span>Liquidity desk</span> enters the payment
          </li>
          <li className={paid || p?.status === "approved" ? "done" : p?.status === "requested" ? "now" : ""}>
            <span>Head of Treasury</span> authorises it on-chain (four-eyes)
          </li>
          <li className={paid ? "done" : p?.status === "approved" ? "now" : ""}>
            <span>Liquidity desk</span> releases it: credit drawn and payment settled atomically
          </li>
        </ol>
        {p?.status === "requested" && (
          <>
            <table className="table compact checks" aria-label="Pre-approval checks">
              <caption>Authorisation checks</caption>
              <tbody>
                <tr>
                  <td>Amount within the unused intraday credit line (collateral value after haircut)</td>
                  <td className="r">{pAmt <= avail ? <Status tone="ok">Pass</Status> : <Status tone="bad">Fail</Status>}</td>
                </tr>
                <tr>
                  <td>Beneficiary is a T2 participant on Bank A&apos;s approved list</td>
                  <td className="r">
                    <Status tone="ok">Pass</Status>
                  </td>
                </tr>
                <tr>
                  <td>Single-use reference and nonce; expiry within 24 h (enforced by contract)</td>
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
                  act("approve", "Payment authorised", "Head of Treasury", async () => {
                    const r = await V.approvePayment(m, w, c, p);
                    setSaved((x) => ({ ...x, payment: x.payment && { ...x.payment, status: "approved" } }));
                    return { hash: r.hash, detail: `${p.ref} · ${eur(pAmt)}` };
                  })
                }
              >
                Authorise as Head of Treasury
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
                act("execute", "Payment settled", "Liquidity desk", async () => {
                  const r = await V.executePayment(m, w, c, p);
                  setSaved((x) => ({ ...x, payment: x.payment && { ...x.payment, status: "paid" }, paidOnce: true }));
                  return { hash: r.hash, detail: `${p.ref} · ${eur(pAmt)} to ${m.supplier.name}, funded by intraday credit` };
                })
              }
            >
              Execute payment
            </Btn>
          </div>
        )}
        {paid && p && (
          <Note tone="ok">
            <b>Settled.</b> {m.supplier.name} received {eur(pAmt)} in central bank money. Bank A&apos;s own balance was not touched: the payment was funded by intraday
            credit, with the note still pledged. Repay before the end of the day; otherwise the Eurosystem turns it into overnight borrowing at the marginal lending rate
            {v?.rates?.marginalLending ? ` (${v.rates.marginalLending.rate.toFixed(2)}%)` : ""}.
            <div className="actions">
              {s.debt > 0n && (
                <button type="button" className="btn secondary small" onClick={() => setOpen("repay")}>
                  Continue to end of day
                </button>
              )}
              <button type="button" className="btn ghost small" onClick={() => setAnother(true)}>
                New payment
              </button>
            </div>
          </Note>
        )}
        {err("pay")}
        {err("approve")}
        {err("execute")}
        <OnChain items={saved.activity}>
          The Head of Treasury signs <code>approve_payment</code> over the exact beneficiary, asset, amount, reference hash, version, expiry and nonce. The liquidity desk then
          signs <code>pay</code>: the controller draws credit from the pool (<code>submit</code>, request type 4) and transfers it to the beneficiary in the same transaction.
          Any changed field is rejected; each reference settles once.
        </OnChain>
      </>
    ),
    repay: (
      <>
        {s.debt > 0n || s.locked > 0n ? (
          <KV
            rows={[
              ["Intraday credit outstanding", <b>{eur(num(s.debt))}</b>, "strong"],
              ["T2 balance", eur(cash)],
              ["Collateral pledged", `${units(s.locked)} nominal`],
            ]}
          />
        ) : (
          <Note tone="ok">
            <b>Closed.</b> Intraday credit repaid and collateral released. Start another day from step 1 or 3, or reset the sandbox from the top bar.
          </Note>
        )}
        <div className="actions">
          {s.debt > 0n && cash < num(s.debt) * 1.002 && (
            <Btn
              busy={busy === "inflow"}
              disabled={!!busy}
              onClick={() =>
                act("inflow", "Incoming T2 payments received", "Other banks (simulated)", async () => {
                  // The afternoon inflows: at least the payment made, and enough to repay with buffer.
                  const due = Math.ceil(Math.max(pAmt, num(s.debt) * 1.002 - cash));
                  const r = await api("inflow", { business: V.kp(w.business).publicKey(), amount: String(due) });
                  return { hash: r.hash, detail: `${eur(due)} credited to the T2 account` };
                })
              }
            >
              Receive incoming payments
            </Btn>
          )}
          <Btn
            busy={busy === "repay"}
            kind={s.debt > 0n && cash < num(s.debt) * 1.002 ? "secondary" : "primary"}
            disabled={!!busy || s.debt === 0n || cash < num(s.debt) * 1.002}
            onClick={() =>
              act("repay", "Intraday credit repaid", "Liquidity desk", async () => {
                const r = await V.repayAll(m, w, c);
                return { hash: r.hash, detail: eur(num(s.debt)) };
              })
            }
          >
            Repay intraday credit
          </Btn>
          <Btn
            kind="secondary"
            busy={busy === "unlock"}
            disabled={!!busy || s.locked === 0n || s.debt > 0n}
            onClick={() =>
              act("unlock", "Collateral released from central bank pool", "Liquidity desk", async () => {
                const r = await V.unlock(m, w, c, s.locked + 10_000_000n);
                return { hash: r.hash, detail: `${units(s.locked)} nominal` };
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
                act("sell", "Collateral sold (DvP)", "Liquidity desk + Dealer", async () => {
                  const r = await V.trade(m, w, api, "sell", (Math.floor(num(walletT) * 1e7) / 1e7).toFixed(7));
                  return { hash: r.hash, detail: `${amt(num(walletT))} nominal for ${eur(Number(r.quote.cash) / 1e7)}` };
                })
              }
            >
              Sell {amt(num(walletT))} nominal
            </Btn>
          )}
        </div>
        {s.debt > 0n && s.locked > 0n && <p className="hint">Collateral can be released after repayment.</p>}
        {s.debt > 0n && cash < num(s.debt) * 1.002 && <p className="hint">The T2 balance does not cover the credit yet: receive the afternoon&apos;s incoming payments first.</p>}
        {err("inflow")}
        {err("repay")}
        {err("unlock")}
        {err("sell")}
        <OnChain items={saved.activity}>
          Incoming payments are simulated by a transfer from the simulated central bank account. <code>repay</code> returns the credit to the pool and closes the liability (any
          excess is refunded). <code>withdraw</code> returns the collateral; Blend permits it only while remaining credit stays covered.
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
      setSaved(() => ({ ...empty, wallets, controller, activity: [{ label: "Account opened", signer: "System", detail: "T2 balance EUR 10,000,000.00 · intraday credit line active", at: Date.now() }] }));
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
      {!onboarded && (
        <>
          <Landing onStart={start} steps={setupSteps} error={setupError} started={started} v={val} />
          <div className="landing-more">
            <Infrastructure v={val} />
          </div>
        </>
      )}
      {onboarded && !snap && (
        <main className="loading">
          <Spinner /> Loading positions from Stellar
        </main>
      )}
      {onboarded && snap && (
        <main className="console">
          <div className="grid">
            <Workflow s={snap} v={val} saved={saved} setSaved={setSaved} act={act} busy={busy} error={error} />
            <Statement s={snap} v={val} />
          </div>
          <Haircut v={val} />
          <div className="grid even">
            <Positions s={snap} controller={saved.controller!} />
            <Stress s={snap} v={val} />
          </div>
          <Market v={val} />
          <Infrastructure v={val} />
        </main>
      )}
      <footer className="foot">
        <p>
          Sandbox on Stellar testnet. {BILL} mirrors the ESM note {inst.isin} (Eurosystem-eligible, haircut category II) and is valued from exchange and ECB data, but it is a
          demo token with no value or claim. The central bank, its money ({CASH} token) and its credit facility are simulated on a Blend pool. Haircuts follow the Eurosystem
          schedule and calibration method.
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
