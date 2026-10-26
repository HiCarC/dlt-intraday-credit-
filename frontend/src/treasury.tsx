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
import {
  amount,
  fixed,
  format,
  grouped,
  pretty,
  rate,
  ratePct,
  short,
  until,
  utc,
} from "./display";
import { paymentState } from "./payment-state.mjs";
import "./style.css";
type Tone = "ok" | "warn" | "bad" | "idle";
// Order follows the page: the locator picks the last section above the reading line.
const sections = [
  ["overview", "Overview"],
  ["payments", "Payments"],
  ["position", "Collateral & debt"],
  ["route", "Route"],
  ["monitoring", "Monitoring"],
] as const;
const explorer = "https://stellar.expert/explorer/testnet";
const cx = (...names: (string | false | undefined | null)[]) =>
  names.filter(Boolean).join(" ");
const units = (v: unknown) =>
  typeof v === "string" && /^\d+$/.test(v) ? grouped(BigInt(v)) : String(v);
const big = (v: unknown) =>
  typeof v === "string" && /^\d+$/.test(v) ? BigInt(v) : undefined;
const hashShort = (h: string) => (h ? `${h.slice(0, 6)}…${h.slice(-4)}` : "—");
const sourceLabel = (s: string) =>
  s === "manual-unverified-payable" ? "Manual reference, unverified payable" : s;
const kindLabel = (k: string) =>
  ({
    POOL_FREEZE: "Pool freeze",
    CLAWBACK: "Clawback",
    MONITORING_GAP: "Monitoring gap",
    DEPENDENCY_CHANGED: "Dependency changed",
    AGENT_CHANGED: "Token agent changed",
    CUSTODY_UNAUTHORIZED: "Custody unauthorized",
  })[k] ?? k;
const clock = (seconds: number) => utc(seconds * 1000).slice(11);
const Lock = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" className="lock">
    <path
      d="M5 7V5a3 3 0 0 1 6 0v2"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
    />
    <rect x="3.5" y="7" width="9" height="7" rx="1.2" fill="currentColor" />
  </svg>
);
// Shown instead of an action the connected role cannot take. The gated button
// itself stays in the accessibility tree, disabled, so its name and state remain.
function Locked({ children }: { children: ReactNode }) {
  return (
    <p className="locked">
      <Lock />
      <span>{children}</span>
    </p>
  );
}
function Amount({ value, unit }: { value: unknown; unit?: string }) {
  if (typeof value !== "bigint")
    return (
      <span className="amt na" title="Unavailable">
        —
      </span>
    );
  return (
    <span
      className={cx("amt", value === 0n && "zero")}
      title={`${grouped(value)}${unit ? ` ${unit}` : ""}`}
    >
      {fixed(value)}
      {unit && <small> {unit}</small>}
    </span>
  );
}
function Gauge({ value }: { value: number | null }) {
  const min = 0.9,
    max = 2.6;
  const at = (v: number) =>
    `${((Math.min(Math.max(v, min), max) - min) / (max - min)) * 100}%`;
  return (
    <div className="gauge" aria-hidden="true">
      <div className="track">
        <span className="zone liq" style={{ width: at(1) }} />
        <span
          className="zone risk"
          style={{ left: at(1), width: `calc(${at(1.2)} - ${at(1)})` }}
        />
        {value !== null && (
          <span
            className={cx("marker", value < 1.2 && "bad")}
            style={{ left: at(value) }}
          />
        )}
      </div>
      <div className="ticks">
        {[1, 1.5, 2, 2.5].map((t) => (
          <span key={t} style={{ left: at(t) }}>
            {t.toFixed(2)}
          </span>
        ))}
      </div>
    </div>
  );
}
function Cell(props: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
  tone?: string;
}) {
  return (
    <div className={cx("cell", props.tone)}>
      <dt>
        {props.label}
        <span className="sr-only">:</span>
      </dt>{" "}
      <dd>
        <b>{props.value}</b>
        {props.note && (
          <>
            {" "}
            <small>{props.note}</small>
          </>
        )}
      </dd>
    </div>
  );
}
function Section(props: {
  id: string;
  title: string;
  lede?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      id={props.id}
      className="block wrap"
      aria-labelledby={`${props.id}-title`}
    >
      <header className="block-head">
        <h2 id={`${props.id}-title`}>{props.title}</h2>
        {props.lede && <p>{props.lede}</p>}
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
  // Payment actions, shared by the register row and the presented cheque.
  // Bodies are unchanged from the per-row handlers.
  const approvePayment = (p: any) =>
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
    }, `approve:${p.id}`);
  const payPayment = (p: any) =>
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
    }, `pay:${p.id}`);
  const nowSec = Math.floor(now / 1000);
  const routeOpen = admissionState === "APPROVED_TESTNET";
  const approverName = short(m?.approver ?? ""),
    businessName = short(m?.business ?? "");
  const sorted = [...payments].sort(
    (a, b) =>
      Number(b.payment?.expires ?? 0) - Number(a.payment?.expires ?? 0),
  );
  // Presentation only: the payment the connected role is most likely to act on.
  const presented = (() => {
    const pick = (want: string) =>
      sorted.find(
        (p) =>
          Number(p.payment?.expires ?? 0) > nowSec &&
          paymentState(p).next === want,
      );
    const ready = pick("pay"),
      waiting = pick("approve");
    return approver ? (waiting ?? ready) : (ready ?? waiting);
  })();
  const presentedState = presented ? paymentState(presented) : undefined;
  const risk = !!view && (view.liquidatable || !!view.auction);
  const routeBlocked = !!admission && !routeOpen;
  const hero = risk
    ? {
        kicker: "Liquidation exposure",
        tone: "bad",
        title: `${view.liquidatable ? "Liquidatable on Blend" : "Blend auction open"}${view.auction ? ", with an auction active" : ""}.${routeBlocked ? " The route is suspended; payments are blocked." : ""}`,
      }
    : routeBlocked
      ? {
          kicker:
            admissionState === "EXPIRED" ? "Route expired" : "Route suspended",
          tone: "bad",
          title:
            "Supply, approval and payment are blocked onchain until the approver renews the route.",
        }
      : presentedState?.next === "pay"
        ? {
            kicker: "Ready to pay",
            tone: "",
            title: business
              ? "One supplier payment is approved. Borrow and pay it in a single transaction."
              : "This supplier payment is approved onchain. The business borrows and pays it in one transaction.",
          }
        : presentedState
          ? {
              kicker: "Awaiting approval",
              tone: "",
              title: approver
                ? "A supplier payment is prepared. Approve the exact amount onchain to release it."
                : "A supplier payment is prepared and waits for the approver’s onchain signature.",
            }
          : session
            ? {
                kicker: "No payment waiting",
                tone: "",
                title:
                  "No supplier payment is waiting. Prepare an exact payment and it is presented here.",
              }
            : {
                kicker: "Treasury credit on Blend",
                tone: "",
                title:
                  "Borrow against committed collateral and pay a verified supplier in one transaction.",
              };
  const hfValue =
    view?.oracleUsable && typeof view.health === "bigint"
      ? Number(view.health) / 1e7
      : null;
  const reason = (r: string | false) => (r ? r : undefined);
  const cheque = (p: any | undefined) => {
    const s = presentedState;
    const expires = Number(p?.payment?.expires ?? 0);
    const sum = big(p?.payment?.amount);
    const asset = p ? codeOf(p.payment?.asset) : code(debt);
    const attested =
      p &&
      suppliers.some((x) => x.address === p.payment?.recipient && x.active);
    const left = expires - nowSec;
    return (
      <section
        className={cx("cheque", !p && "blank")}
        aria-label={p ? "Presented supplier payment" : "Specimen supplier payment"}
      >
        <div className="cheque-face">
          <div className="stub">
            <p className="overprint">Specimen · testnet · no value</p>
            {p ? (
              <>
                <p className="stub-label">Approval expires</p>
                <p className="countdown">
                  {left < 3600
                    ? `${Math.max(1, Math.floor(left / 60))} min`
                    : until(expires, now).replace(/^in /, "")}
                </p>
                <p className="stub-time">{clock(expires)}</p>
                <p className="stub-label">Source</p>
                <p className="stub-text">{sourceLabel(p.source)}</p>
              </>
            ) : (
              <>
                <p className="stub-label">No payment presented</p>
                <p className="stub-text">
                  {session
                    ? "Prepare an exact payment in the register; it is presented here."
                    : "Connect Freighter and sign in to see prepared payments."}
                </p>
              </>
            )}
          </div>
          <div className="cheque-body">
            <div className="cq-top">
              <p className="issuer">
                Blend Treasury Credit
                <span>Supplier payment authorization · Stellar testnet</span>
              </p>
              <p className="cq-no">
                No. <code title={p?.id}>{p ? hashShort(p.id) : "——"}</code>
              </p>
            </div>
            <div className="cq-payee">
              <span className="sc">Pay to the order of</span>
              <span className="cq-line">
                {p ? (
                  <>
                    <code title={p.payment?.recipient}>
                      {short(p.payment?.recipient ?? "")}
                    </code>
                    {attested && <small>attested</small>}
                  </>
                ) : (
                  <span className="ph">An attested supplier</span>
                )}
              </span>
              <span className="cq-amount">
                <b title={sum !== undefined ? `${grouped(sum)} ${asset}` : undefined}>
                  {sum !== undefined ? fixed(sum) : "—"}
                </b>
                <small>{asset}</small>
              </span>
            </div>
            <div className="cq-drawn">
              <span className="sc">Drawn on</span>
              <span>
                Blend V2 pool <code>{short(m?.contracts.pool ?? "")}</code> ·
                new {asset} borrow against {code("collateral")} collateral
              </span>
            </div>
            <div className="cq-sigs">
              <div className="sig">
                <div className="sig-slot">
                  {!p || !s ? (
                    <span className="ph">Approver approves the exact amount</span>
                  ) : s.authorization === "approved" ? (
                    <span className="signature">Approved onchain</span>
                  ) : s.authorization === "revoked" ? (
                    <span className="sig-bad">Approval revoked</span>
                  ) : !approver ? (
                    <Locked>Approver {approverName} signs</Locked>
                  ) : routeBlocked ? (
                    <span className="sig-bad">Route suspended · approval blocked</span>
                  ) : (
                    <button
                      className={cx(
                        s.next === "approve" && "primary",
                        "present",
                        loading(`approve:${p.id}`),
                      )}
                      disabled={!can || !approver}
                      onClick={() => approvePayment(p)}
                    >
                      Approve exact onchain payment
                    </button>
                  )}
                </div>
                <p className="sig-cap">
                  Approver <code>{approverName}</code>
                </p>
              </div>
              <div className="sig wide">
                <div className="sig-slot">
                  {!p || !s ? (
                    <span className="ph">
                      Business borrows and pays in one transaction
                    </span>
                  ) : !business ? (
                    <Locked>Business {businessName} signs</Locked>
                  ) : routeBlocked ? (
                    <span className="sig-bad">
                      Route suspended · payment blocked onchain
                    </span>
                  ) : s.next === "pay" ? (
                    <button
                      className={cx("primary", "present", loading(`pay:${p.id}`))}
                      disabled={!can || !business}
                      onClick={() => payPayment(p)}
                    >
                      Borrow and pay supplier atomically
                    </button>
                  ) : (
                    <span className="ph">Signs after the approver</span>
                  )}
                </div>
                <p className="sig-cap">
                  Business signature · Blend lends and the supplier is paid in
                  one transaction
                </p>
              </div>
            </div>
            <p className="micr" aria-hidden="true">
              ⑈ {p ? hashShort(p.id) : "——"} ⑈{" "}
              {short(m?.contracts.controller ?? "")} ⑈{" "}
              {sum !== undefined ? format(sum) : "———"} ⑈ {asset}
            </p>
          </div>
        </div>
      </section>
    );
  };
  const others = payments.length - (presented ? 1 : 0);
  return (
    <div className="shell">
      <header className={cx("mast", (wallet || session) && "has-who")}>
        <div className={cx("progress", busy && "on")} aria-hidden="true" />
        <div className="mast-in wrap">
          <a className="brand" href="#overview">
            Treasury Credit
          </a>
          <nav aria-label="Sections" ref={navRef}>
            {sections.map(([id, name]) => (
              <a
                key={id}
                href={`#${id}`}
                className={cx(here === id && "selected")}
                aria-current={here === id ? "location" : undefined}
              >
                {name}
              </a>
            ))}
          </nav>
          <div className="account">
            <div className="who">
              {wallet ? (
                <code title={wallet}>{short(wallet)}</code>
              ) : (
                <span className="none">No wallet connected</span>
              )}
              {(wallet || session) && (
                <p className="roles">
                  <span>
                    Wallet role: <b>{role}</b>
                  </span>
                  <span>
                    API role: <b>{session?.role ?? "Not signed in"}</b>
                  </span>
                </p>
              )}
            </div>
            <button
              className={cx("sm", "connect", !wallet && "primary", loading("connect"))}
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
                "sm",
                "signin",
                wallet && !session && "primary",
                loading("login"),
                !wallet && "sr-only",
              )}
              disabled={!can || !wallet}
              title={reason(!wallet && "Connect a wallet first")}
              onClick={() =>
                run(async () => {
                  if (m) {
                    await login(m, wallet);
                    setSession(await api("/session"));
                  }
                }, "login")
              }
            >
              Sign in<span className="sr-only"> to private workflow</span>
            </button>
          </div>
        </div>
      </header>
      <main>
        <div className="notice wrap" role="note">
          <div className="notice-text">
            <p>
              <strong>Stellar testnet prototype.</strong> SIMRWA, SIMUSDC and
              SIMUSDT0 are synthetic test tokens with no security backing, not
              real USDC or USDT0. Production routes are blocked.
            </p>
            <details>
              <summary>Details</summary>
              <p>
                <strong>Production routes blocked.</strong> SIMRWA, SIMUSDC and
                SIMUSDT0 are synthetic. The pool runs the official Blend V2 WASM;
                backstop data and lending capital are fixtures.{" "}
                {redstone
                  ? "Prices relay RedStone mainnet USTRY, USDC and USDT0 observations through a testnet publisher. SIMRWA tracks the USTRY reference; this does not provide token backing or direct RedStone verification on testnet."
                  : "Prices are synthetic fixtures."}{" "}
                No formally eligible security, real USDC/USDT0 route or issuer
                agreement is established.
              </p>
            </details>
          </div>
          <p className={cx("sync", !view && "bad")}>
            <span>
              {view
                ? "Live reads"
                : "Reads unavailable; borrowing estimates disabled"}
            </span>
            {view && <span>Ledger {Number(view.ledger).toLocaleString("en-US")}</span>}
            <span>
              Last successful refresh:{" "}
              {lastSuccess ? utc(lastSuccess) : "Unavailable"}
            </span>
          </p>
        </div>
        {wallet && !business && !approver && (
          <p className="hint wrap">
            This wallet is not assigned to the deployment. Connect the business
            or approver wallet; roles are fixed at deployment.
          </p>
        )}
        <div className="feedback wrap">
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
                className={cx("ghost", "sm", loading("recheck"))}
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

        <section id="overview" aria-labelledby="overview-title">
          <div className="hero wrap">
            <div className="present">
              <p className={cx("kicker", hero.tone)}>{hero.kicker}</p>
              <h1 id="overview-title">{hero.title}</h1>
              {cheque(presented)}
              <div className="after">
                {presented && (
                  <details>
                    <summary>Exact payment fields</summary>
                    <pre>{pretty(presented.payment)}</pre>
                  </details>
                )}
                {others > 0 ? (
                  <a href="#payments">
                    {others} {presented ? "more " : ""}payment
                    {others === 1 ? "" : "s"} in the register
                  </a>
                ) : (
                  <a href="#payments">How a payment moves</a>
                )}
              </div>
            </div>
            <aside className="statement" aria-label="Position">
              <p className="label">Health factor</p>
              <p
                className={cx("hf", hfValue !== null && hfValue < 1.2 && "bad")}
                title={health}
              >
                {hfValue !== null ? fixed(view.health) : "—"}
              </p>
              <Gauge value={hfValue} />
              <p className={cx("hf-note", view?.liquidatable && "bad")}>
                {!view?.oracleUsable
                  ? "Oracle or pool reads unavailable."
                  : view.liquidatable
                    ? "Liquidatable on Blend."
                    : view.health === null
                      ? "No debt. Not liquidatable."
                      : "Not liquidatable. Blend may auction the position below 1.00."}
              </p>
              <dl className="ledger">
                <div>
                  <dt>Committed collateral</dt>
                  <dd>
                    <Amount value={row("collateral")?.col} unit={code("collateral")} />
                  </dd>
                </div>
                <div>
                  <dt>Held in wallet</dt>
                  <dd>
                    <Amount
                      value={row("collateral")?.wallet}
                      unit={code("collateral")}
                    />
                  </dd>
                </div>
                <div>
                  <dt>Accrued debt</dt>
                  <dd>
                    {["usd", "usdt"].map((k) => (
                      <span key={k} className="line">
                        <Amount value={row(k)?.debt} unit={code(k)} />
                      </span>
                    ))}
                  </dd>
                </div>
                <div className="em">
                  <dt>Indicative available credit</dt>
                  <dd>
                    <Amount
                      value={row(debt)?.indicativeAvailable ?? undefined}
                      unit={code(debt)}
                    />
                  </dd>
                </div>
                <div>
                  <dt>Borrow APR</dt>
                  <dd>
                    <span className="amt" title={rate(row(debt)?.apr)}>
                      {ratePct(row(debt)?.apr)}
                    </span>
                  </dd>
                </div>
                <div>
                  <dt>Pool cash</dt>
                  <dd>
                    <Amount value={row(debt)?.cash} unit={code(debt)} />
                  </dd>
                </div>
              </dl>
              {redstone && (
                <p aria-label="RedStone reference prices" className="prices">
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
                        <code>
                          {row?.price
                            ? `$${(Number(row.price.price) / 10 ** Number(view.oracleDecimals)).toFixed(7)}`
                            : "Unavailable"}
                        </code>{" "}
                        ·{" "}
                      </span>
                    );
                  })}
                  Relay observation:{" "}
                  {view?.rows[0]?.price
                    ? new Date(
                        Number(view.rows[0].price.timestamp) * 1000,
                      ).toISOString()
                    : "Unavailable"}
                  .
                </p>
              )}
            </aside>
          </div>
          <section className="strip wrap" aria-label="System status">
            <dl>
              <Cell
                label="Route admission"
                tone={admissionTone === "bad" ? "bad" : undefined}
                value={
                  (
                    {
                      APPROVED_TESTNET: "Approved",
                      EXPIRED: "Expired",
                      "SUSPENDED / NOT APPROVED": "Suspended",
                    } as Record<string, string>
                  )[admissionState] ?? "Unavailable"
                }
                note={
                  admission
                    ? admission.active
                      ? `testnet · expires ${until(admission.expires_at, now)}`
                      : BigInt(admission.expires_at) > 0n
                        ? `last expiry ${until(admission.expires_at, now)}`
                        : "not approved"
                    : "admission unavailable"
                }
              />
              <Cell
                label="Application pause"
                tone={view?.config.paused ? "bad" : undefined}
                value={
                  view ? <code>{String(view.config.paused)}</code> : "Unavailable"
                }
                note={
                  view &&
                  (view.config.paused ? "new borrowing stopped" : "borrowing open")
                }
              />
              <Cell
                label="Pool"
                tone={view && !poolActive ? "bad" : undefined}
                value={view ? (poolActive ? "Active" : "Restricted") : "Unavailable"}
                note={view && `status ${view.pool.status}`}
              />
              <Cell
                label="Oracle"
                tone={view && !view.oracleUsable ? "bad" : undefined}
                value={
                  view ? (view.oracleUsable ? "Usable" : "Stale or missing") : "Unavailable"
                }
                note={view?.oracleUsable ? "under pool policy" : undefined}
              />
              <Cell
                label="Liquidation"
                tone={view?.liquidatable || view?.auction ? "bad" : undefined}
                value={
                  !view?.oracleUsable
                    ? "Unavailable"
                    : view.liquidatable
                      ? "Eligible"
                      : "Not eligible"
                }
                note={
                  view?.auction
                    ? "auction active"
                    : view?.auctionError
                      ? "auction read unavailable"
                      : view
                        ? "no auction"
                        : undefined
                }
              />
            </dl>
          </section>
        </section>

        <Section
          id="payments"
          title="Payment register"
          lede="Approval expires after ten minutes. Accounting changes require explicit onchain revocation; opaque/manual references are unverified payables."
        >
          <ol className="flow" aria-label="How a payment moves">
            {(
              [
                ["Attest supplier", "Approver"],
                ["Prepare exact payment", "Either party, signed in"],
                ["Approve onchain", "Approver"],
                ["Borrow and pay atomically", "Business"],
              ] as const
            ).map(([step, who], i) => (
              <li key={step}>
                <span className="n">{i + 1}</span>
                <span>
                  {step}
                  <small>{who}</small>
                </span>
              </li>
            ))}
          </ol>
          <div className="register">
            <div className="register-head" aria-hidden="true">
              <span>Invoice</span>
              <span>Payee</span>
              <span className="num">Amount</span>
              <span>Onchain approval</span>
              <span>Next step</span>
            </div>
            {!payments.length && (
              <p className="empty">
                {session
                  ? "No payments prepared yet."
                  : "Sign in to the private workflow to see prepared payments."}
              </p>
            )}
            {sorted.map((p) => {
              const state = paymentState(p),
                { paid, next } = state,
                approved = paid || state.authorization === "approved",
                revoked = !paid && state.authorization === "revoked";
              const expires = Number(p.payment?.expires ?? 0);
              const lastTx = p.history?.filter((h: any) => h.hash).at(-1);
              const sum = big(p.payment?.amount);
              return (
                <article
                  key={p.id}
                  className={cx(
                    "payment",
                    next === "pay" && "ready",
                    paid && "settled",
                    revoked && "revoked",
                  )}
                >
                  <header>
                    <div className="c-inv">
                      <code className="hash" title={p.id}>
                        {p.id}
                      </code>
                      <small>{sourceLabel(p.source)}</small>
                    </div>
                    <div className="c-payee">
                      <code title={p.payment?.recipient}>
                        {short(p.payment?.recipient ?? "")}
                      </code>
                    </div>
                    <div className="c-amt">
                      {sum !== undefined ? (
                        <Amount value={sum} unit={codeOf(p.payment?.asset)} />
                      ) : (
                        units(p.payment?.amount)
                      )}
                    </div>
                    <div className="c-state">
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
                      <small
                        className={cx(
                          "when",
                          !paid && !revoked && expires > nowSec && "soon",
                        )}
                      >
                        {paid
                          ? "Borrowed and paid in one transaction"
                          : revoked
                            ? "Revoked onchain"
                            : expires > nowSec
                              ? `Expires ${until(expires, now)} · ${clock(expires)}`
                              : `Expired ${until(expires, now)}`}
                      </small>
                    </div>
                  </header>
                  <ol
                    className="steps"
                    title="Prepared, approved onchain, paid supplier"
                  >
                    <li className="done">
                      <span className="sr-only">Prepared</span>
                    </li>
                    <li className={revoked ? "revoked" : approved ? "done" : ""}>
                      <span className="sr-only">
                        {revoked ? "Approval revoked" : "Approved onchain"}
                      </span>
                    </li>
                    <li className={paid ? "done" : ""}>
                      <span className="sr-only">Paid supplier</span>
                    </li>
                  </ol>
                  <div className="c-next">
                    {!paid && !approver && next === "approve" && (
                      <Locked>Approver {approverName} signs</Locked>
                    )}
                    {!paid && !business && next === "pay" && (
                      <Locked>Business {businessName} signs</Locked>
                    )}
                    <div className="actions">
                      {!paid && (
                        <button
                          className={cx(
                            next === "approve" && "primary",
                            loading(`approve:${p.id}`),
                            (!approver || next !== "approve") && "sr-only",
                          )}
                          tabIndex={approver && next !== "approve" ? -1 : undefined}
                          disabled={!can || !approver}
                          onClick={() => approvePayment(p)}
                        >
                          Approve exact onchain payment
                        </button>
                      )}
                      {!paid && (
                        <button
                          className={cx(
                            next === "pay" && "primary",
                            loading(`pay:${p.id}`),
                            (!business || next !== "pay") && "sr-only",
                          )}
                          tabIndex={business && next !== "pay" ? -1 : undefined}
                          disabled={!can || !business}
                          onClick={() => payPayment(p)}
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
                            (!approver || !approved) && "sr-only",
                          )}
                          tabIndex={approver && !approved ? -1 : undefined}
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
                          className="txlink"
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
                  </div>
                  <details className="c-fields">
                    <summary>Exact payment fields</summary>
                    <pre>{pretty(p.payment)}</pre>
                  </details>
                </article>
              );
            })}
          </div>
          <div className="panels">
            <div className="panel">
              <div className="panel-head">
                <h3>Supplier verification</h3>
                <span className="who-tag">Approver</span>
              </div>
              <label className="field">
                Supplier wallet
                <textarea
                  className="mono"
                  rows={2}
                  spellCheck={false}
                  value={recipient}
                  onChange={(e) => setRecipient(e.target.value)}
                />
              </label>
              {approver ? (
                <label className="field">
                  Verification evidence (private)
                  <textarea
                    rows={2}
                    placeholder="At least 10 characters"
                    value={supplierEvidence}
                    onChange={(e) => setSupplierEvidence(e.target.value)}
                  />
                </label>
              ) : (
                <Locked>Approver {approverName} attests suppliers</Locked>
              )}
              <div className={cx("actions", !approver && "bare")}>
                <button
                  className={cx(loading("attest"), !approver && "sr-only")}
                  disabled={!can || !approver || !session}
                  title={reason(!session && "Sign in to the private workflow first")}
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
                      <code title={s.address}>{short(s.address)}</code>
                      <span className={cx("st", !s.active && "off")}>
                        {s.active ? "Active" : "Inactive"}
                      </span>
                      {s.address !== recipient ? (
                        <button
                          className="ghost sm"
                          aria-label={`Use ${short(s.address)} as supplier wallet`}
                          onClick={() => setRecipient(s.address)}
                        >
                          Use
                        </button>
                      ) : (
                        <span className="sel">In use</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <p className="note">
                {suppliers.length
                  ? `${suppliers.length} supplier record${suppliers.length === 1 ? "" : "s"}.`
                  : "No supplier records."}{" "}
                A wallet attestation does not automatically prove invoice
                delivery.
              </p>
            </div>
            <div className="panel">
              <div className="panel-head">
                <h3>New payment</h3>
                <span className="who-tag">Either party, signed in</span>
              </div>
              <div className="field-row">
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
              </div>
              <p className="note">
                Pays <code>{short(recipient)}</code> in {code(debt)}.{" "}
                <a href="#debt-asset">Change debt asset</a>
              </p>
              <div className="actions">
                <button
                  className={cx("primary", loading("prepare"))}
                  disabled={!can || !session}
                  title={reason(!session && "Sign in to the private workflow first")}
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
        </Section>

        <Section
          id="position"
          title="Collateral and debt"
          lede="Blend health-checks every withdrawal. Simulation is authoritative."
        >
          <div className="panels">
            <div className="panel">
              <div className="panel-head">
                <h3>Collateral</h3>
                <span className="who-tag">{code("collateral")}</span>
              </div>
              <dl className="figs">
                <div>
                  <dt>Committed to Blend</dt>
                  <dd>
                    <Amount value={row("collateral")?.col} />
                  </dd>
                </div>
                <div>
                  <dt>In wallet</dt>
                  <dd>
                    <Amount value={row("collateral")?.wallet} />
                  </dd>
                </div>
                <div>
                  <dt>Indicative withdrawable</dt>
                  <dd>
                    <Amount value={row("collateral")?.indicativeWithdrawable ?? undefined} />
                  </dd>
                </div>
              </dl>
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
              {!business && (
                <Locked>Business {businessName} supplies and withdraws</Locked>
              )}
              <div className="actions">
                <button
                  className={cx("primary", loading("supply"), !business && "sr-only")}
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
                  className={cx(loading("withdraw"), !business && "sr-only")}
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
              </div>
              <p className="note">
                Requested withdrawal simulation: {withdrawQuote ?? "Not requested"}
              </p>
              <button
                className={cx("ghost", "sm", "setup", loading("trust"), !business && "sr-only")}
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
            <div className="panel">
              <div className="panel-head">
                <h3>Debt</h3>
                <label className="field inline">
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
                </label>
              </div>
              <dl className="figs">
                <div>
                  <dt>Accrued debt</dt>
                  <dd>
                    <Amount value={row(debt)?.debt} />
                  </dd>
                </div>
                <div>
                  <dt>Indicative available credit</dt>
                  <dd>
                    <Amount value={row(debt)?.indicativeAvailable ?? undefined} />
                  </dd>
                </div>
                <div>
                  <dt>Borrow APR</dt>
                  <dd>
                    <span className="amt" title={rate(row(debt)?.apr)}>
                      {ratePct(row(debt)?.apr)}
                    </span>
                  </dd>
                </div>
              </dl>
              <p className="note">
                The debt asset applies to repayment and to newly prepared
                supplier payments. Interest accrues on Blend.
              </p>
              <dl className="kv">
                <dt>Repayment debit limit</dt>
                <dd>
                  <span className="amt">
                    {value || "—"} <small>{code(debt)}</small>
                  </span>
                </dd>
              </dl>
              {!business && <Locked>Business {businessName} repays</Locked>}
              <div className={cx("actions", !business && "bare")}>
                <button
                  className={cx(loading("repay"), !business && "sr-only")}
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
          <div className="table-wrap">
            <table className="assets">
              <caption>Assets in this deployment</caption>
              <thead>
                <tr>
                  <th scope="col">Asset</th>
                  <th scope="col" className="num">Business wallet</th>
                  <th scope="col" className="num">Committed collateral</th>
                  <th scope="col" className="num">Accrued debt</th>
                  <th scope="col" className="num">Pool cash</th>
                  <th scope="col" className="num">Borrow APR</th>
                </tr>
              </thead>
              <tbody>
                {["collateral", "usd", "usdt"].map((k) => {
                  const r = row(k);
                  const [name, note] = (m?.assets[k]?.label ?? k).split(" — ");
                  return (
                    <tr key={k}>
                      <th scope="row">
                        <b>{name}</b>
                        {note && <small>{note}</small>}
                      </th>
                      <td className="num">
                        <Amount value={r?.wallet} />
                      </td>
                      <td className="num">
                        <Amount value={r?.col} />
                      </td>
                      <td className="num">
                        <Amount value={r?.debt} />
                      </td>
                      <td className="num">
                        <Amount value={r?.cash} />
                      </td>
                      <td className="num">
                        <span className="amt" title={r ? rate(r.apr) : "Unavailable"}>
                          {r ? ratePct(r.apr) : "—"}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <details className="how">
            <summary>How these estimates work</summary>
            <p>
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
          </details>
        </Section>

        <Section
          id="route"
          title="Route and incidents"
          lede="Expiring route admission gates supply, approval and payment onchain."
        >
          <dl className="facts">
            <dt>Route admission</dt>
            <dd>
              <p>
                Technical testnet admission:{" "}
                <strong className={cx(admissionTone === "bad" && "bad")} title={admissionState}>
                  {(
                    {
                      APPROVED_TESTNET: "approved for testnet",
                      EXPIRED: "expired",
                      "SUSPENDED / NOT APPROVED": "suspended or not approved",
                    } as Record<string, string>
                  )[admissionState] ?? "unavailable"}
                </strong>
                . This is not legal or institutional approval.
              </p>
              {admission && BigInt(admission.expires_at) > 0n && (
                <small>
                  {admission.active ? "Expires" : "Last expiry"}{" "}
                  {utc(Number(admission.expires_at) * 1000)} (
                  {until(admission.expires_at, now)})
                </small>
              )}
            </dd>
            <dt>Token agent</dt>
            <dd>
              Authorized token agent <code>{short(m?.agent ?? "")}</code>.
              Original issuer remains part of the asset identity. The agent has
              native token-admin powers.
            </dd>
            <dt>Issuer custody</dt>
            <dd>
              <ul className="inline-list">
                {custody.map((name, i) => (
                  <li key={name}>
                    {name}:{" "}
                    <b className={cx(view && !view.custodyAuthorization[i] && "bad")}>
                      {view
                        ? view.custodyAuthorization[i]
                          ? "authorized"
                          : "revoked"
                        : "Unavailable"}
                    </b>
                  </li>
                ))}
              </ul>
              <small>
                Current issuer custody permissions. Revoked custody blocks new
                app borrowing; business receipt revocation blocks withdrawals.
                The pinned release accepts prices up to 24 hours old.
              </small>
            </dd>
          </dl>
          <div className="panel controls">
            <div className="panel-head">
              <h3>Approver controls</h3>
              <span className="who-tag">Approver</span>
            </div>
            {approver ? (
              <label className="field">
                Route evidence note
                <textarea
                  rows={2}
                  value={routeEvidence}
                  onChange={(e) => setRouteEvidence(e.target.value)}
                />
                <small>Also recorded as the note on incident resolutions.</small>
              </label>
            ) : (
              <Locked>
                Approver {approverName} approves, renews or suspends the route
              </Locked>
            )}
            <div className={cx("actions", !approver && "bare")}>
              <button
                className={cx("primary", loading("approve-route"), !approver && "sr-only")}
                disabled={!can || !approver || !session}
                title={reason(approver && !session && "Sign in to the private workflow first")}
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
                className={cx("destructive", loading("suspend"), !approver && "sr-only")}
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
            Issuer incidents
            {incidents.length > 0 && <span className="count">{incidents.length}</span>}
          </h3>
          {!incidents.length && (
            <p className="empty">
              {session
                ? "No issuer freeze or clawback observed."
                : "Sign in to the private workflow to see incident records."}
            </p>
          )}
          {incidents.map((i) => (
            <article key={i.id} className={cx("incident", i.status !== "RESOLVED" && "open")}>
              <header>
                <strong>{kindLabel(i.kind)}</strong>
                <span className={cx("badge", i.status === "RESOLVED" ? "ok" : "bad")}>
                  {i.status}
                </span>
              </header>
              <p>
                Pool loss attribution: <b>{i.lossAttribution}</b>. Recording an
                incident does not forgive debt or repair Blend accounting.
              </p>
              <dl className="kv">
                {i.openedAt && (
                  <>
                    <dt>Observed</dt>
                    <dd>{utc(i.openedAt)}</dd>
                  </>
                )}
                {i.ledger && (
                  <>
                    <dt>Ledger</dt>
                    <dd>
                      <code>{Number(i.ledger).toLocaleString("en-US")}</code>
                    </dd>
                  </>
                )}
                {i.amount && (
                  <>
                    <dt>Amount</dt>
                    <dd>
                      <code>{units(i.amount)}</code> SIMRWA
                    </dd>
                  </>
                )}
              </dl>
              {i.status !== "RESOLVED" && !approver && (
                <Locked>
                  Approver {approverName} records the resolution; recording does
                  not reactivate the route.
                </Locked>
              )}
              <div className="actions">
                {i.status !== "RESOLVED" && (
                  <button
                    className={cx(loading(`resolve:${i.id}`), !approver && "sr-only")}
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
                {i.hash && (
                  <a
                    className="txlink"
                    href={`${explorer}/tx/${i.hash}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Issuer transaction ↗
                  </a>
                )}
              </div>
              <details>
                <summary>Incident record and snapshots</summary>
                <pre>{pretty(i)}</pre>
              </details>
            </article>
          ))}
        </Section>

        <Section
          id="monitoring"
          title="Monitoring"
          lede="Liquidation exposure and unattended upkeep."
        >
          <dl className="facts">
            <dt>Auction</dt>
            <dd>
              {view?.auction ? (
                <>
                  <b className="bad">Active on Blend</b>
                  <details>
                    <summary>Auction record</summary>
                    <pre>{pretty(view.auction)}</pre>
                  </details>
                </>
              ) : view?.auctionError ? (
                <>
                  Read unavailable
                  <small>{view.auctionError}</small>
                </>
              ) : view ? (
                "None"
              ) : (
                "Unavailable"
              )}
            </dd>
            <dt>Unattended monitoring</dt>
            <dd>
              <b>
                {connector?.monitor?.available
                  ? "Available"
                  : "Unavailable / not yet run"}
              </b>
              <small>
                Last success: {connector?.monitor?.lastSuccess ?? "Not yet run"}{" "}
                · Open incidents: {connector?.monitor?.openIncidents ?? "Unknown"}
              </small>
            </dd>
            <dt>Backend monitoring</dt>
            <dd>
              <b>{monitor?.available ? "Available" : "Unavailable"}</b>
              <small>
                Last success: {monitor?.lastSuccess ?? "Unavailable"} · Open
                incidents: {monitor?.openIncidents ?? "Unknown"}
              </small>
            </dd>
          </dl>
          {connector?.maintenanceFailure && (
            <p role="note" className="warnline">
              Last monitoring failure: {connector.maintenanceFailure.at} —{" "}
              {connector.maintenanceFailure.error}
            </p>
          )}
          {!approver && (
            <Locked>Approver {approverName} can pause new app borrowing</Locked>
          )}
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
              className={cx("destructive", loading("pause"), !approver && "sr-only")}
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
          </div>
          <details className="how">
            <summary>How liquidation works on Blend</summary>
            <p>
              Auctions are externally created and filled on Blend. This
              controller cannot restrict pool-wide liquidators or override an
              auction. A liquidator may acquire pool positions before any
              withdrawal; issuer permission requirements remain an admission
              blocker.
            </p>
          </details>
          <details className="how">
            <summary>Pool reserve factors, indices and oracle observations</summary>
            <pre>{view ? pretty(view) : "Unavailable"}</pre>
          </details>
        </Section>
      </main>
      <footer className="foot">
        <div className="wrap foot-in">
          <section aria-labelledby="deployment-title">
            <h2 id="deployment-title">Deployment</h2>
            <dl className="deploy">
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
            <p className="note">
              Actors are fixed at deployment. A connected arbitrary wallet
              cannot impersonate the business or approver.
            </p>
          </section>
          <div className="foot-notes">
            <p>
              {view
                ? `Testnet synced · ledger ${Number(view.ledger).toLocaleString("en-US")} · refreshes every 15 s`
                : lastSuccess
                  ? "Testnet reads failing"
                  : "Connecting to testnet"}
            </p>
            <p>
              <a href="/submission.html">
                Architecture, walkthrough and evidence →
              </a>
            </p>
            <p>
              Stellar testnet prototype. Synthetic tokens
              {redstone ? "" : ", prices"}, backstop and liquidity; no production
              readiness is claimed.
            </p>
          </div>
        </div>
      </footer>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
