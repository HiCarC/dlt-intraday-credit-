import * as S from "@stellar/stellar-sdk";
import React, { useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  api,
  connectTreasury,
  login,
  snapshot,
  read,
  transact,
  status,
  paymentArgs,
  trustSyntheticAssets,
  type Manifest,
} from "./treasury-chain";
import { amount, format, grouped, pretty, short, until, utc } from "./display";
import { paymentState } from "./payment-state.mjs";
import "./style.css";
type Tone = "ok" | "warn" | "bad" | "idle";
const sections = [
  ["overview", "Overview"],
  ["position", "Position"],
  ["payments", "Supplier payments"],
  ["route", "Route & incidents"],
  ["monitoring", "Monitoring"],
] as const;
const explorer = "https://stellar.expert/explorer/testnet";
const cx = (...names: (string | false | undefined)[]) =>
  names.filter(Boolean).join(" ");
const units = (v: unknown) =>
  typeof v === "string" && /^\d+$/.test(v) ? grouped(BigInt(v)) : String(v);
const Tick = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path
      d="M3.5 8.5l3 3 6-7"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
const Lock = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path
      d="M5 7V5a3 3 0 0 1 6 0v2"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
    />
    <rect x="3.5" y="7" width="9" height="7" rx="1.5" fill="currentColor" />
  </svg>
);
function Needs({ who, ok }: { who: string; ok: boolean }) {
  return (
    <span
      className={cx("needs", ok && "ok")}
      title={ok ? `${who}: satisfied` : `${who} required`}
    >
      {ok ? <Tick /> : <Lock />}
      {who}
    </span>
  );
}
function Check({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <li className="check">
      <i className={cx("dot", tone)} aria-hidden="true" />
      <span>{children}</span>
    </li>
  );
}
function Stat(props: {
  label: string;
  tone?: Tone;
  value: ReactNode;
  sub?: ReactNode;
}) {
  return (
    <div className={cx("stat", props.tone)}>
      <span className="stat-label">{props.label}</span>
      <strong>{props.value}</strong>
      {props.sub && <small>{props.sub}</small>}
    </div>
  );
}
function Section(props: {
  id: string;
  index: string;
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      id={props.id}
      className="panel"
      aria-labelledby={`${props.id}-title`}
    >
      <header className="section-head">
        <div>
          <p className="eyebrow">{props.index}</p>
          <h2 id={`${props.id}-title`}>{props.title}</h2>
        </div>
        {props.aside}
      </header>
      {props.children}
    </section>
  );
}
function App() {
  const [m, setM] = useState<Manifest>(),
    [wallet, setWallet] = useState(""),
    [view, setView] = useState<any>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [session, setSession] = useState<any>(),
    [payments, setPayments] = useState<any[]>([]),
    [suppliers, setSuppliers] = useState<any[]>([]),
    [lastSuccess, setLastSuccess] = useState(""),
    [monitor, setMonitor] = useState<any>(),
    [connector, setConnector] = useState<any>(),
    [tx, setTx] = useState<any>(() =>
      JSON.parse(localStorage.getItem("treasury-pending") ?? "null"),
    );
  const [withdrawQuote, setWithdrawQuote] = useState<string>(),
    [value, setValue] = useState("1000"),
    [debt, setDebt] = useState("usd"),
    [recipient, setRecipient] = useState(""),
    [paymentAmount, setPaymentAmount] = useState("100"),
    [xeroId, setXeroId] = useState(""),
    [supplierEvidence, setSupplierEvidence] = useState(""),
    [contactId, setContactId] = useState("");
  const [admission, setAdmission] = useState<any>();
  const [incidents, setIncidents] = useState<any[]>([]);
  const [routeEvidence, setRouteEvidence] = useState(
    "Synthetic testnet route; no regulatory approval",
  );
  const [active, setActive] = useState(""),
    [here, setHere] = useState("overview"),
    [now, setNow] = useState(Date.now());
  const refreshing = useRef<Promise<void> | null>(null),
    navRef = useRef<HTMLElement>(null);
  async function refresh(man = m, force = false) {
    if (!man) return;
    if (refreshing.current) {
      if (!force) return;
      await refreshing.current;
      return refresh(man, true);
    }
    const task = (async () => {
      try {
        const next = await snapshot(man);
        setView(next);
        setLastSuccess(next.at);
        setError("");
      } catch (e) {
        setView(undefined);
        setError(String(e));
      }
      try {
        const apiStatus = await api("/status");
        setConnector(apiStatus);
        setAdmission((await api("/route-status")).admission);
        if (apiStatus.controller !== man.contracts.controller)
          throw new Error("Private API belongs to another controller");
        const sess = await api("/session");
        const [records, verified, observations] = await Promise.all([
          api("/payments"),
          api("/suppliers"),
          api("/monitor"),
        ]);
        setPayments(records);
        setSuppliers(verified);
        setMonitor(observations);
        setSession(sess);
        setIncidents(await api("/incidents"));
      } catch {
        setSession(undefined);
        setPayments([]);
        setSuppliers([]);
        setMonitor(undefined);
      }
    })();
    refreshing.current = task;
    try {
      await task;
    } finally {
      if (refreshing.current === task) refreshing.current = null;
    }
  }

  useEffect(() => {
    fetch("/deployment.json")
      .then((r) => {
        if (!r.ok) throw new Error("Treasury fixtures have not been deployed");
        return r.json();
      })
      .then((x) => {
        setM(x);
        setRecipient(x.supplier);
        refresh(x);
      })
      .catch((e) => setError(String(e)));
  }, []);
  useEffect(() => {
    if (!m) return;
    const tick = () => {
      if (document.visibilityState === "visible") refresh();
    };
    const timer = setInterval(tick, 15000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [m]);
  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 30000);
    const root = document.documentElement,
      nav = navRef.current;
    let frame = 0,
      settle = 0,
      intent = "";
    const top = (id: string) =>
      document.getElementById(id)?.getBoundingClientRect().top ?? Infinity;
    // The section crossing a reading line below the sticky header is current;
    // at maximum scroll the last section is, since it may never reach the line.
    const locate = () => {
      frame = 0;
      const line = Math.max(
        innerHeight * 0.25,
        (parseFloat(getComputedStyle(root).scrollPaddingTop) || 0) + 8,
      );
      const bottom = scrollY + innerHeight >= root.scrollHeight - 2;
      const natural: string = bottom
        ? sections[sections.length - 1][0]
        : sections.reduce<string>(
            (at, [id]) => (top(id) <= line ? id : at),
            sections[0][0],
          );
      if (!intent) return setHere(natural);
      // A clicked link stays selected while its smooth scroll runs, and
      // afterwards only if that section was actually reached.
      clearTimeout(settle);
      settle = window.setTimeout(() => {
        const target = intent;
        intent = "";
        setHere(
          top(target) <= line || (bottom && top(target) < innerHeight)
            ? target
            : natural,
        );
      }, 150);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(locate);
    };
    const choose = (e: MouseEvent) => {
      const id = (e.target as Element)
        .closest("a")
        ?.getAttribute("href")
        ?.slice(1);
      if (!id) return;
      intent = id;
      setHere(id);
      schedule();
    };
    addEventListener("scroll", schedule, { passive: true });
    addEventListener("resize", schedule);
    nav?.addEventListener("click", choose);
    schedule();
    return () => {
      clearInterval(clock);
      cancelAnimationFrame(frame);
      clearTimeout(settle);
      removeEventListener("scroll", schedule);
      removeEventListener("resize", schedule);
      nav?.removeEventListener("click", choose);
    };
  }, []);
  useEffect(() => {
    const nav = navRef.current,
      link = nav?.querySelector(`a[href="#${here}"]`);
    if (!nav || !link || nav.scrollWidth <= nav.clientWidth) return;
    const box = nav.getBoundingClientRect(),
      item = link.getBoundingClientRect();
    nav.scrollTo({
      left:
        nav.scrollLeft + item.left - box.left - (box.width - item.width) / 2,
    });
  }, [here]);
  async function run(fn: () => Promise<any>, key = "") {
    setBusy(true);
    setActive(key);
    setError("");
    try {
      await fn();
      await refresh(m, true);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
      setActive("");
    }
  }
  function record(t: any) {
    setTx(t);
    localStorage.setItem("treasury-pending", JSON.stringify(t));
  }
  async function send(method: string, args: object) {
    if (!m) throw new Error("No deployment");
    if (tx?.stage === "pending")
      throw new Error(
        "Recheck the pending transaction before submitting another operation",
      );
    if (
      ["supply", "approve_payment", "pay"].includes(method) &&
      (!admission?.active ||
        BigInt(admission.expires_at) <= BigInt(Math.floor(Date.now() / 1000)))
    )
      throw Error("Route is suspended, unapproved or expired");
    const r = await transact(m, wallet, method, args, (h) =>
      record({ hash: h, stage: "pending" }),
    );
    record(r);
    return r;
  }
  const business = wallet === m?.business,
    approver = wallet === m?.approver;
  const can = !!m && !busy;
  const loading = (key: string) => (active === key ? "loading" : undefined);
  const row = (k: string) => view?.rows.find((r: any) => r.key === k);
  const code = (k: string) => m?.assets[k]?.code ?? k;
  const codeOf = (contract: string) =>
    code(
      Object.keys(m?.contracts ?? {}).find(
        (k) => m?.contracts[k] === contract,
      ) ?? "",
    ) || short(contract);
  const admissionState = admission
    ? admission.active
      ? BigInt(admission.expires_at) > BigInt(Math.floor(now / 1000))
        ? "APPROVED_TESTNET"
        : "EXPIRED"
      : "SUSPENDED / NOT APPROVED"
    : "Unavailable";
  const admissionTone: Tone =
    admissionState === "APPROVED_TESTNET"
      ? "ok"
      : admissionState === "Unavailable"
        ? "idle"
        : "bad";
  const poolActive = view ? [0, 1].includes(view.pool.status) : false;
  const health = view?.oracleUsable
    ? view.health === null
      ? "No debt"
      : format(view.health)
    : "Unavailable";
  const custody = ["Pool custody", "Controller custody", "Business receipt"];
  const role = business ? "Business" : approver ? "Approver" : "Unassigned";
  const redstone = m?.oraclePricing?.mode === "redstone-mainnet-mirror";
  const txTone: Tone =
    tx?.stage === "confirmed" ? "ok" : tx?.stage === "failed" ? "bad" : "warn";
  return (
    <div className="shell">
      <div className={cx("progress", busy && "on")} aria-hidden="true" />
      <aside>
        <a className="brand" href="#overview">
          Treasury<span>Credit</span>
        </a>
        <p className="eyebrow">Blend V2 · Stellar testnet</p>
        <nav aria-label="Sections" ref={navRef}>
          {sections.map(([id, name], i) => (
            <a
              key={id}
              href={`#${id}`}
              className={cx(here === id && "selected")}
              aria-current={here === id ? "location" : undefined}
            >
              <small>0{i + 1}</small>
              {name}
            </a>
          ))}
        </nav>
        <div className="sidebar-note">
          <p>
            <i
              className={cx("dot", view ? "ok" : lastSuccess ? "bad" : "idle")}
              aria-hidden="true"
            />
            {view
              ? "Testnet synced"
              : lastSuccess
                ? "Testnet reads failing"
                : "Connecting to testnet"}
          </p>
          {view && <small>Ledger {view.ledger} · refreshes every 15s</small>}
          <a href="/submission.html">
            Architecture, walkthrough and evidence →
          </a>
        </div>
      </aside>
      <main>
        <header className="top">
          <div>
            <p className="eyebrow">Synthetic assets · testnet prototype</p>
            <h1>Treasury Credit on Blend</h1>
            <p className="lede">
              One business controller · shared Blend custody · Stellar testnet
            </p>
          </div>
          <div className={cx("wallet", wallet && "connected")}>
            <div className="wallet-id">
              <span className={cx("avatar", role.toLowerCase())} />
              <div>
                <code title={wallet || undefined}>{short(wallet)}</code>
                <p className="roles">
                  <span>
                    Wallet role: <b>{role}</b>
                  </span>
                  <span>
                    API role: <b>{session?.role ?? "Not signed in"}</b>
                  </span>
                </p>
              </div>
            </div>
            <div className="wallet-actions">
              <button
                className={cx(!wallet && "primary", loading("connect"))}
                disabled={!can}
                onClick={() =>
                  run(async () => {
                    if (m) {
                      setWallet(await connectTreasury(m));
                      setSession(undefined);
                      setPayments([]);
                      setSuppliers([]);
                      setMonitor(undefined);
                      try {
                        await api("/logout", {});
                      } catch {}
                    }
                  }, "connect")
                }
              >
                Connect Freighter
              </button>
              <button
                className={cx(
                  wallet && !session && "primary",
                  loading("login"),
                )}
                disabled={!can || !wallet}
                onClick={() =>
                  run(async () => {
                    if (m) {
                      await login(m, wallet);
                      setSession(await api("/session"));
                    }
                  }, "login")
                }
              >
                Sign in to private workflow
              </button>
            </div>
            {wallet && !business && !approver && (
              <p className="wallet-hint">
                This wallet is not assigned to the deployment. Connect the
                business or approver wallet; roles are fixed at deployment.
              </p>
            )}
          </div>
        </header>
        <p role="note" className="notice">
          <strong>Production routes blocked.</strong> SIMRWA, SIMUSDC and
          SIMUSDT0 are synthetic. The pool runs the official Blend V2 WASM;
          backstop data and lending capital are fixtures.{" "}
          {redstone
            ? "Prices relay RedStone mainnet USTRY, USDC and USDT0 observations through a testnet publisher. SIMRWA tracks the USTRY reference; this does not provide token backing or direct RedStone verification on testnet."
            : "Prices are synthetic fixtures."}{" "}
          No formally eligible security, real USDC/USDT0 route or issuer
          agreement is established.
        </p>
        {redstone && (
          <p aria-label="RedStone reference prices">
            <strong>RedStone reference prices: </strong>
            {(
              [
                ["collateral", "USTRY"],
                ["usd", "USDC"],
                ["usdt", "USDT0"],
              ] as const
            ).map(([key, symbol]) => {
              const row = view?.rows.find((r: any) => r.key === key);
              return (
                <span key={key}>
                  {symbol}:{" "}
                  {row?.price
                    ? `$${(Number(row.price.price) / 10 ** Number(view.oracleDecimals)).toFixed(7)}`
                    : "Unavailable"}{" "}
                  ·{" "}
                </span>
              );
            })}
            Relay observation:{" "}
            {view?.rows[0]?.price
              ? new Date(Number(view.rows[0].price.timestamp) * 1000).toISOString()
              : "Unavailable"}
            .
          </p>
        )}
        <div className="feedback">
          {error && (
            <div role="alert" className="alert">
              <span>{error.replace(/^Error: /, "")}</span>
              <button
                className="icon"
                aria-label="Dismiss error"
                onClick={() => setError("")}
              >
                ×
              </button>
            </div>
          )}
          {tx && (
            <div role="status" className={cx("txbar", txTone)}>
              <span className={cx("badge", txTone)}>{tx.stage}</span>
              <span className="txbar-text">
                Transaction{" "}
                <a
                  target="_blank"
                  rel="noreferrer"
                  href={`${explorer}/tx/${tx.hash}`}
                >
                  {tx.hash}
                </a>
                {tx.stage === "pending" &&
                  " Confirmation is unknown; do not resubmit."}
              </span>
              <button
                className={cx("ghost", loading("recheck"))}
                onClick={() =>
                  run(async () => {
                    if (m) record(await status(m, tx.hash));
                  }, "recheck")
                }
              >
                Recheck status
              </button>
              {tx.stage !== "pending" && (
                <button
                  className="icon"
                  aria-label="Dismiss transaction"
                  onClick={() => {
                    setTx(null);
                    localStorage.removeItem("treasury-pending");
                  }}
                >
                  ×
                </button>
              )}
            </div>
          )}
        </div>

        <section id="overview" aria-label="Overview">
          <div className="stats">
            <Stat
              label="Route admission"
              tone={admissionTone}
              value={
                (
                  {
                    APPROVED_TESTNET: "Approved",
                    EXPIRED: "Expired",
                    "SUSPENDED / NOT APPROVED": "Suspended",
                  } as Record<string, string>
                )[admissionState] ?? "—"
              }
              sub={
                admission
                  ? `Technical testnet route · expires ${until(admission.expires_at, now)}`
                  : "Admission unavailable"
              }
            />
            <Stat
              label="Health factor"
              tone={
                !view?.oracleUsable ? "idle" : view.liquidatable ? "bad" : "ok"
              }
              value={health === "Unavailable" ? "—" : health}
              sub={
                view?.oracleUsable
                  ? view.liquidatable
                    ? "Liquidatable on Blend"
                    : "Not liquidatable"
                  : "Oracle or pool reads unavailable"
              }
            />
            <Stat
              label="Committed collateral"
              value={
                row("collateral") ? (
                  <>
                    {grouped(row("collateral").col)}
                    <small> {code("collateral")}</small>
                  </>
                ) : (
                  "—"
                )
              }
              sub={
                row("collateral")
                  ? `Business wallet holds ${grouped(row("collateral").wallet)}`
                  : "Unavailable"
              }
            />
            <Stat
              label="Accrued debt"
              value={
                view ? (
                  <span className="debts">
                    {["usd", "usdt"].map((k) => (
                      <span key={k}>
                        {grouped(row(k)?.debt)}
                        <small> {code(k)}</small>
                      </span>
                    ))}
                  </span>
                ) : (
                  "—"
                )
              }
              sub="Interest accrues on Blend"
            />
          </div>
          <div className="overview-grid">
            <div className="card">
              <h3>System checks</h3>
              <ul className="checks">
                <Check
                  tone={!view ? "idle" : view.config.paused ? "warn" : "ok"}
                >
                  Application pause:{" "}
                  <b>{view ? String(view.config.paused) : "Unavailable"}</b>
                  {view &&
                    (view.config.paused
                      ? " · new borrowing stopped"
                      : " · borrowing open")}
                </Check>
                <Check tone={!view ? "idle" : poolActive ? "ok" : "bad"}>
                  Pool status: <b>{view?.pool.status ?? "Unavailable"}</b>
                  {view && (poolActive ? " · active" : " · restricted")}
                </Check>
                <Check tone={!view ? "idle" : view.oracleUsable ? "ok" : "bad"}>
                  Oracle prices:{" "}
                  <b>
                    {view
                      ? view.oracleUsable
                        ? "usable under pool policy"
                        : "stale or missing"
                      : "Unavailable"}
                  </b>
                </Check>
                {custody.map((name, i) => (
                  <Check
                    key={name}
                    tone={
                      !view
                        ? "idle"
                        : view.custodyAuthorization[i]
                          ? "ok"
                          : "bad"
                    }
                  >
                    {name}:{" "}
                    <b>
                      {view
                        ? view.custodyAuthorization[i]
                          ? "authorized"
                          : "revoked"
                        : "Unavailable"}
                    </b>
                  </Check>
                ))}
              </ul>
              <p className="muted">
                Current issuer custody permissions. Revoked custody blocks new
                app borrowing; business receipt revocation blocks withdrawals.
                The pinned release accepts prices up to 24 hours old.
              </p>
            </div>
            <div className="card">
              <h3>Deployment</h3>
              <dl className="facts">
                {(
                  [
                    ["Pool", m?.contracts.pool, "contract"],
                    ["Controller", m?.contracts.controller, "contract"],
                    ["Business", m?.business, "account"],
                    ["Approver", m?.approver, "account"],
                    ["Token agent", m?.agent, "account"],
                  ] as const
                ).map(([label, id, kind]) => (
                  <React.Fragment key={label}>
                    <dt>{label}</dt>
                    <dd>
                      {id ? (
                        <a
                          className="address"
                          href={`${explorer}/${kind}/${id}`}
                          target="_blank"
                          rel="noreferrer"
                          title={id}
                        >
                          {short(id)} ↗
                        </a>
                      ) : (
                        "—"
                      )}
                    </dd>
                  </React.Fragment>
                ))}
              </dl>
              <p className="muted">
                Actors are fixed at deployment. A connected arbitrary wallet
                cannot impersonate the business or approver.
              </p>
            </div>
          </div>
        </section>

        <Section
          id="position"
          index="01 · Position"
          title="Pool and collateral"
          aside={
            <p className={cx("sync", view ? "ok" : "bad")}>
              <span>
                Last successful refresh:{" "}
                {lastSuccess ? utc(lastSuccess) : "Unavailable"}
              </span>
              <span className="badge-inline">
                {view
                  ? "Live reads"
                  : "Reads unavailable; borrowing estimates disabled"}
              </span>
            </p>
          }
        >
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Asset</th>
                  <th>Wallet</th>
                  <th>Committed collateral</th>
                  <th>Indicative withdrawable</th>
                  <th>Accrued debt</th>
                  <th>Pool cash</th>
                  <th>Indicative borrow APR</th>
                  <th>Indicative available credit</th>
                </tr>
              </thead>
              <tbody>
                {["collateral", "usd", "usdt"].map((k) => {
                  const r = row(k);
                  const [name, note] = (m?.assets[k]?.label ?? k).split(" — ");
                  const na = (text: string) => (
                    <span className="na">{text}</span>
                  );
                  return (
                    <tr key={k} className={cx(k === debt && "selected")}>
                      <td>
                        <b>{name}</b>
                        {note && <small>{note}</small>}
                      </td>
                      <td>{r ? grouped(r.wallet) : na("Unavailable")}</td>
                      <td>{r ? grouped(r.col) : na("Unavailable")}</td>
                      <td>
                        {k === "collateral"
                          ? r?.indicativeWithdrawable !== null &&
                            r?.indicativeWithdrawable !== undefined
                            ? grouped(r.indicativeWithdrawable)
                            : na("Unavailable")
                          : na("Not collateral")}
                      </td>
                      <td>{r ? grouped(r.debt) : na("Unavailable")}</td>
                      <td>{r ? grouped(r.cash) : na("Unavailable")}</td>
                      <td>
                        {r ? `${Number(r.apr) / 100000}%` : na("Unavailable")}
                      </td>
                      <td>
                        {k === "collateral"
                          ? na("Not a debt route")
                          : r?.indicativeAvailable !== null &&
                              r?.indicativeAvailable !== undefined
                            ? grouped(r.indicativeAvailable)
                            : na("Unavailable")}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="muted">
            Blend handles interest, custody health checks and external
            liquidation; our application pause does not stop auctions. Credit
            estimates include pool cash, utilization limits and risk factors;
            rounding, auctions, minimum collateral and execution-time changes
            can reduce the executable amount. Simulation is authoritative.
            Committed collateral is encumbered and cannot be counted toward
            another pool or pledge. Withdrawable collateral includes the pool’s
            minimum effective collateral and health margin, pool cash and
            integer rounding. It is an estimate; simulate the exact requested
            withdrawal.
          </p>
          <div className="split">
            <div className="card">
              <div className="card-head">
                <h3>Collateral</h3>
                <Needs who="Business" ok={business} />
              </div>
              <label className="field">
                Collateral amount
                <span className="unit-input">
                  <input
                    inputMode="decimal"
                    value={value}
                    onChange={(e) => {
                      setValue(e.target.value);
                      setWithdrawQuote(undefined);
                    }}
                  />
                  <span>{code("collateral")}</span>
                </span>
                <small>Also used as the debit limit when repaying.</small>
              </label>
              <div className="actions">
                <button
                  className={cx("primary", loading("supply"))}
                  disabled={!can || !business}
                  onClick={() =>
                    run(
                      () => send("supply", { amount: amount(value) }),
                      "supply",
                    )
                  }
                >
                  Supply to Blend
                </button>
                <button
                  className={loading("withdraw")}
                  disabled={!can || !business}
                  onClick={() =>
                    run(
                      () => send("withdraw", { amount: amount(value) }),
                      "withdraw",
                    )
                  }
                >
                  Withdraw through Blend health checks
                </button>
              </div>
              <div className="simulate">
                <button
                  className={cx("ghost", loading("simulate"))}
                  disabled={!can}
                  onClick={() =>
                    run(async () => {
                      setWithdrawQuote(undefined);
                      const received = await read(m!, "treasury", "withdraw", {
                        amount: amount(value),
                      });
                      setWithdrawQuote(
                        `${format(received)} SIMRWA would be returned at ${new Date().toISOString()}; no transaction submitted. Re-simulate before signing.`,
                      );
                    }, "simulate")
                  }
                >
                  Simulate requested withdrawal
                </button>
                <p>
                  Requested withdrawal simulation:{" "}
                  {withdrawQuote ?? "Not requested"}
                </p>
              </div>
              <button
                className={cx("ghost", "setup", loading("trust"))}
                disabled={!can || !business}
                onClick={() =>
                  run(async () => {
                    if (m)
                      record(
                        await trustSyntheticAssets(m, wallet, (h) =>
                          record({ hash: h, stage: "pending" }),
                        ),
                      );
                  }, "trust")
                }
              >
                Add synthetic test asset trustlines
              </button>
            </div>
            <div className="card">
              <div className="card-head">
                <h3>Debt</h3>
                <Needs who="Business" ok={business} />
              </div>
              <label className="field">
                Debt asset
                <select
                  id="debt-asset"
                  aria-label="Debt asset"
                  value={debt}
                  onChange={(e) => setDebt(e.target.value)}
                >
                  <option value="usd">SIMUSDC</option>
                  <option value="usdt">SIMUSDT0</option>
                </select>
                <small>
                  Applies to repayment and to newly prepared supplier payments.
                </small>
              </label>
              <dl className="facts">
                <dt>Accrued debt</dt>
                <dd>
                  {row(debt) ? `${grouped(row(debt).debt)} ${code(debt)}` : "—"}
                </dd>
                <dt>Indicative available credit</dt>
                <dd>
                  {row(debt)?.indicativeAvailable != null
                    ? `${grouped(row(debt).indicativeAvailable)} ${code(debt)}`
                    : "Unavailable"}
                </dd>
                <dt>Repayment debit limit</dt>
                <dd>
                  {value || "—"} {code(debt)}
                </dd>
              </dl>
              <div className="actions">
                <button
                  className={loading("repay")}
                  disabled={!can || !business}
                  onClick={() =>
                    run(
                      () =>
                        send("repay", {
                          asset: m!.contracts[debt],
                          max_amount: amount(value),
                          close: true,
                        }),
                      "repay",
                    )
                  }
                >
                  Repay accrued debt (amount is debit limit)
                </button>
              </div>
            </div>
          </div>
        </Section>

        <Section
          id="payments"
          index="02 · Supplier payments"
          title="Private suppliers and payments"
        >
          <ol className="flow">
            {(
              [
                ["Attest supplier", "Approver"],
                ["Prepare exact payment", "Signed in"],
                ["Approve onchain", "Approver"],
                ["Borrow and pay atomically", "Business"],
              ] as const
            ).map(([step, who], i) => (
              <li key={step}>
                <b>{i + 1}</b>
                <span>
                  {step}
                  <small>{who}</small>
                </span>
              </li>
            ))}
          </ol>
          <div className="split">
            <div className="card">
              <div className="card-head">
                <h3>Supplier verification</h3>
                <span className="needs-group">
                  <Needs who="Approver" ok={approver} />
                  <Needs who="Signed in" ok={!!session} />
                </span>
              </div>
              <label className="field">
                Supplier wallet
                <input
                  className="mono"
                  value={recipient}
                  onChange={(e) => setRecipient(e.target.value)}
                />
              </label>
              <label className="field">
                Verification evidence (private)
                <input
                  placeholder="At least 10 characters"
                  value={supplierEvidence}
                  onChange={(e) => setSupplierEvidence(e.target.value)}
                />
              </label>
              <div className="actions">
                <button
                  className={loading("attest")}
                  disabled={!can || !approver || !session}
                  onClick={() =>
                    run(
                      () =>
                        api("/suppliers", {
                          address: recipient,
                          evidence: supplierEvidence,
                          xeroContactId: contactId || null,
                        }),
                      "attest",
                    )
                  }
                >
                  Attest supplier verification
                </button>
              </div>
              {suppliers.length > 0 && (
                <ul className="suppliers">
                  {suppliers.map((s) => (
                    <li key={s.address}>
                      <i
                        className={cx("dot", s.active ? "ok" : "idle")}
                        aria-hidden="true"
                      />
                      <code title={s.address}>{short(s.address)}</code>
                      {s.address !== recipient && (
                        <button
                          className="ghost small"
                          onClick={() => setRecipient(s.address)}
                        >
                          Use
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <p className="muted">
                {suppliers.length} supplier records. A wallet attestation does
                not automatically prove invoice delivery.
              </p>
            </div>
            <div className="card">
              <div className="card-head">
                <h3>New payment</h3>
                <Needs who="Signed in" ok={!!session} />
              </div>
              <label className="field">
                Payment amount
                <span className="unit-input">
                  <input
                    inputMode="decimal"
                    value={paymentAmount}
                    onChange={(e) => setPaymentAmount(e.target.value)}
                  />
                  <span>{code(debt)}</span>
                </span>
              </label>
              <label className="field">
                Invoice reference
                <input
                  placeholder="e.g. INV-2041"
                  value={xeroId}
                  onChange={(e) => setXeroId(e.target.value)}
                />
              </label>
              <p className="muted">
                Pays <code>{short(recipient)}</code> in {code(debt)}.{" "}
                <a href="#debt-asset">Change debt asset</a>
              </p>
              <div className="actions">
                <button
                  className={cx("primary", loading("prepare"))}
                  disabled={!can || !session}
                  onClick={() =>
                    run(
                      () =>
                        api("/payments", {
                          recipient,
                          amount: paymentAmount,
                          asset: m!.contracts[debt],
                          reference: xeroId,
                        }),
                      "prepare",
                    )
                  }
                >
                  Prepare exact payment
                </button>
              </div>
            </div>
          </div>
          <h3 className="list-title">
            Payments <span className="count">{payments.length}</span>
          </h3>
          {!payments.length && (
            <p className="empty">
              {session
                ? "No payments prepared yet."
                : "Sign in to the private workflow to see prepared payments."}
            </p>
          )}
          {[...payments]
            .sort(
              (a, b) =>
                Number(b.payment?.expires ?? 0) -
                Number(a.payment?.expires ?? 0),
            )
            .map((p) => {
              const state = paymentState(p),
                { paid, next } = state,
                approved = paid || state.authorization === "approved",
                revoked = !paid && state.authorization === "revoked";
              const expires = Number(p.payment?.expires ?? 0);
              const lastTx = p.history?.filter((h: any) => h.hash).at(-1);
              return (
                <article key={p.id} className="payment">
                  <header>
                    <div>
                      <strong className="amount">
                        {units(p.payment?.amount)}{" "}
                        <small>{codeOf(p.payment?.asset)}</small>
                      </strong>
                      <span className="muted">
                        to{" "}
                        <code title={p.payment?.recipient}>
                          {short(p.payment?.recipient ?? "")}
                        </code>
                      </span>
                    </div>
                    <span className="badges" title={p.status}>
                      {state.attempt && (
                        <span className={cx("badge", state.attempt[1])}>
                          {state.attempt[0]}
                        </span>
                      )}
                      <span className={cx("badge", state.badge[1])}>
                        {state.badge[0]}
                      </span>
                    </span>
                  </header>
                  <ol className="steps">
                    <li className="done">Prepared</li>
                    <li
                      className={revoked ? "revoked" : approved ? "done" : ""}
                    >
                      {revoked ? "Approval revoked" : "Approved onchain"}
                    </li>
                    <li className={paid ? "done" : ""}>Paid supplier</li>
                  </ol>
                  <dl className="facts">
                    <dt>Invoice hash</dt>
                    <dd>
                      <code>{p.id}</code>
                    </dd>
                    <dt>Source</dt>
                    <dd>{p.source}</dd>
                    <dt>Approval window</dt>
                    <dd>
                      {expires * 1000 > now ? "Expires " : "Expired "}
                      {until(expires, now)}
                    </dd>
                  </dl>
                  <details>
                    <summary>Exact payment fields</summary>
                    <pre>{pretty(p.payment)}</pre>
                  </details>
                  <div className="actions">
                    {!paid && (
                      <button
                        className={cx(
                          next === "approve" && "primary",
                          loading(`approve:${p.id}`),
                        )}
                        disabled={!can || !approver}
                        onClick={() =>
                          run(async () => {
                            await api("/payments/revalidate", {
                              invoice: p.id,
                            });
                            const r = await send("approve_payment", {
                              payment: paymentArgs(p.payment),
                            });
                            await api("/payments/reconcile", {
                              invoice: p.id,
                              hash: r.hash,
                              action: "approve_payment",
                            });
                          }, `approve:${p.id}`)
                        }
                      >
                        Approve exact onchain payment
                      </button>
                    )}
                    {!paid && (
                      <button
                        className={cx(
                          next === "pay" && "primary",
                          loading(`pay:${p.id}`),
                        )}
                        disabled={!can || !business}
                        onClick={() =>
                          run(async () => {
                            await api("/payments/revalidate", {
                              invoice: p.id,
                            });
                            const r = await send("pay", {
                              payment: paymentArgs(p.payment),
                            });
                            await api("/payments/receipt", {
                              invoice: p.id,
                              hash: r.hash,
                            });
                            await api("/payments/reconcile", {
                              invoice: p.id,
                              hash: r.hash,
                            });
                          }, `pay:${p.id}`)
                        }
                      >
                        Borrow and pay supplier atomically
                      </button>
                    )}
                    {p.history
                      ?.filter((h: any) => h.hash)
                      .slice(-1)
                      .map((h: any) => (
                        <button
                          key={h.hash}
                          className={cx(
                            next === "reconcile" ? "primary" : "ghost",
                            loading(`reconcile:${p.id}`),
                          )}
                          disabled={!can || !session}
                          onClick={() =>
                            run(
                              () =>
                                api("/payments/reconcile", {
                                  invoice: p.id,
                                  hash: h.hash,
                                  action: h.action ?? "pay",
                                }),
                              `reconcile:${p.id}`,
                            )
                          }
                        >
                          Reconcile submitted payment
                        </button>
                      ))}
                    {!paid && (
                      <button
                        className={cx(
                          "ghost destructive",
                          loading(`revoke:${p.id}`),
                        )}
                        disabled={!can || !approver}
                        onClick={() =>
                          run(async () => {
                            const r = await send("revoke_payment", {
                              invoice: paymentArgs(p.payment).invoice,
                            });
                            await api("/payments/reconcile", {
                              invoice: p.id,
                              hash: r.hash,
                              action: "revoke_payment",
                            });
                          }, `revoke:${p.id}`)
                        }
                      >
                        Revoke onchain approval
                      </button>
                    )}
                    {lastTx && (
                      <a
                        className="button ghost"
                        href={`${explorer}/tx/${lastTx.hash}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {{
                          approve_payment: "Approval",
                          revoke_payment: "Revocation",
                        }[lastTx.action as string] ?? "Payment"}{" "}
                        transaction ↗
                      </a>
                    )}
                  </div>
                </article>
              );
            })}
          <p className="muted">
            Approval expires after ten minutes. Accounting changes require
            explicit onchain revocation; opaque/manual references are unverified
            payables.
          </p>
        </Section>

        <Section
          id="route"
          index="03 · Route & incidents"
          title="Route admission and issuer incidents"
        >
          <div className={cx("admission", admissionTone)}>
            <p>
              Technical testnet admission: <strong>{admissionState}</strong>.
              This is not legal or institutional approval.
            </p>
            {admission && BigInt(admission.expires_at) > 0n && (
              <small>
                {admission.active ? "Expires" : "Last expiry"}{" "}
                {utc(Number(admission.expires_at) * 1000)} (
                {until(admission.expires_at, now)})
              </small>
            )}
          </div>
          <p className="muted">
            Authorized token agent <code>{short(m?.agent ?? "")}</code>.
            Original issuer remains part of the asset identity. The agent has
            native token-admin powers.
          </p>
          <div className="card">
            <div className="card-head">
              <h3>Approver controls</h3>
              <span className="needs-group">
                <Needs who="Approver" ok={approver} />
                <Needs who="Signed in" ok={!!session} />
              </span>
            </div>
            <label className="field">
              Route evidence note
              <input
                value={routeEvidence}
                onChange={(e) => setRouteEvidence(e.target.value)}
              />
              <small>Also recorded as the note on incident resolutions.</small>
            </label>
            <div className="actions">
              <button
                className={cx("primary", loading("approve-route"))}
                disabled={!can || !approver || !session}
                onClick={() =>
                  run(async () => {
                    await api("/routes", {
                      state: "EVIDENCE_PENDING",
                      evidence: routeEvidence,
                    });
                    const activation = await api("/routes/activation", {});
                    return send("approve_route", {
                      expires_at: BigInt(activation.expires_at),
                      evidence_hash: Uint8Array.from(
                        activation.evidence_hash
                          .match(/../g)
                          .map((x: string) => parseInt(x, 16)),
                      ),
                    });
                  }, "approve-route")
                }
              >
                Approve or renew testnet route
              </button>
              <button
                className={cx("destructive", loading("suspend"))}
                disabled={!can || !approver}
                onClick={() =>
                  run(
                    () =>
                      send("suspend_route", {
                        actor: wallet,
                        reason_ref: S.hash(
                          new TextEncoder().encode("Manual route suspension"),
                        ),
                      }),
                    "suspend",
                  )
                }
              >
                Suspend route
              </button>
            </div>
          </div>
          <h3 className="list-title">
            Issuer incidents <span className="count">{incidents.length}</span>
          </h3>
          {!incidents.length && (
            <p className="empty">
              {session
                ? "No issuer freeze or clawback observed."
                : "Sign in to the private workflow to see incident records."}
            </p>
          )}
          {incidents.map((i) => (
            <article key={i.id} className="incident">
              <header>
                <strong>{i.kind}</strong>
                <span
                  className={cx(
                    "badge",
                    i.status === "RESOLVED" ? "ok" : "bad",
                  )}
                >
                  {i.status}
                </span>
              </header>
              <p>
                Pool loss attribution: <b>{i.lossAttribution}</b>. Recording an
                incident does not forgive debt or repair Blend accounting.
              </p>
              <dl className="facts">
                {i.openedAt && (
                  <>
                    <dt>Observed</dt>
                    <dd>{utc(i.openedAt)}</dd>
                  </>
                )}
                {i.ledger && (
                  <>
                    <dt>Ledger</dt>
                    <dd>{i.ledger}</dd>
                  </>
                )}
                {i.amount && (
                  <>
                    <dt>Amount</dt>
                    <dd>{units(i.amount)} SIMRWA</dd>
                  </>
                )}
              </dl>
              <details>
                <summary>Incident record and snapshots</summary>
                <pre>{pretty(i)}</pre>
              </details>
              <div className="actions">
                {i.hash && (
                  <a
                    className="button ghost"
                    href={`${explorer}/tx/${i.hash}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Issuer transaction ↗
                  </a>
                )}
                {i.status !== "RESOLVED" && (
                  <button
                    className={loading(`resolve:${i.id}`)}
                    disabled={!can || !approver || !session}
                    onClick={() =>
                      run(
                        () =>
                          api("/incidents/resolve", {
                            id: i.id,
                            note: routeEvidence,
                          }),
                        `resolve:${i.id}`,
                      )
                    }
                  >
                    Record incident resolution (does not reactivate)
                  </button>
                )}
              </div>
            </article>
          ))}
        </Section>

        <Section
          id="monitoring"
          index="04 · Monitoring"
          title="Monitoring and liquidation exposure"
        >
          <ul className="checks wide">
            <Check
              tone={
                !view?.oracleUsable ? "idle" : view.liquidatable ? "bad" : "ok"
              }
            >
              Liquidation eligibility:{" "}
              <b>
                {view?.oracleUsable ? String(view.liquidatable) : "Unavailable"}
              </b>
            </Check>
            <Check
              tone={
                view?.auction
                  ? "bad"
                  : view?.auctionError || !view
                    ? "idle"
                    : "ok"
              }
            >
              Active auction:{" "}
              <b>
                {view?.auction
                  ? "Yes"
                  : view?.auctionError
                    ? "Read unavailable"
                    : view
                      ? "None"
                      : "Unavailable"}
              </b>
            </Check>
            <Check tone={connector?.monitor?.available ? "ok" : "idle"}>
              Unattended monitoring:{" "}
              <b>
                {connector?.monitor?.available
                  ? "Available"
                  : "Unavailable / not yet run"}
              </b>{" "}
              · Last success: {connector?.monitor?.lastSuccess ?? "Not yet run"}{" "}
              · Open incidents: {connector?.monitor?.openIncidents ?? "Unknown"}
            </Check>
            <Check tone={monitor?.available ? "ok" : "idle"}>
              Backend monitoring:{" "}
              <b>{monitor?.available ? "Available" : "Unavailable"}</b> · Last
              success: {monitor?.lastSuccess ?? "Unavailable"} · Open incidents:{" "}
              {monitor?.openIncidents ?? "Unknown"}
            </Check>
          </ul>
          {connector?.maintenanceFailure && (
            <p role="note" className="notice warn">
              Last monitoring failure: {connector.maintenanceFailure.at} —{" "}
              {connector.maintenanceFailure.error}
            </p>
          )}
          {view?.auction && <pre>{pretty(view.auction)}</pre>}
          {view?.auctionError && <p className="muted">{view.auctionError}</p>}
          <p className="muted">
            Auctions are externally created and filled on Blend. This controller
            cannot restrict pool-wide liquidators or override an auction. A
            liquidator may acquire pool positions before any withdrawal; issuer
            permission requirements remain an admission blocker.
          </p>
          <div className="actions">
            <button
              className={loading("tick")}
              disabled={!can}
              onClick={() =>
                run(async () => {
                  const response = await fetch(
                    "/api/treasury/maintenance/tick",
                    {
                      method: "POST",
                    },
                  );
                  const result = await response.json();
                  if (!response.ok || result.status === "unavailable")
                    throw Error(result.error ?? "Monitoring unavailable");
                  return result;
                }, "tick")
              }
            >
              Observe and maintain demo now
            </button>
            <button
              className={cx("destructive", loading("pause"))}
              disabled={!can || !approver}
              onClick={() =>
                run(
                  () => send("set_paused", { paused: !view?.config.paused }),
                  "pause",
                )
              }
            >
              Toggle application borrowing pause
            </button>
            <Needs who="Approver" ok={approver} />
          </div>
          <details>
            <summary>
              Pool reserve factors, indices and oracle observations
            </summary>
            <pre>{view ? pretty(view) : "Unavailable"}</pre>
          </details>
        </Section>
        <footer>
          Stellar testnet prototype. Synthetic tokens
          {redstone ? "" : ", prices"}, backstop and liquidity; no production
          readiness is claimed.
        </footer>
      </main>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
