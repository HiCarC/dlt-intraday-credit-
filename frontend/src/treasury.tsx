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
  assetLabel,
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
const Check = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true" className="check">
    <path
      d="M2.5 8.6l3.6 3.4L13.5 4"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
// Health factor scale: liquidation zone below 1.00, approach band to 1.20,
// hairline ticks at exact positions and a slim pointer for the current value.
function Gauge({ value, danger }: { value: number | null; danger?: boolean }) {
  const min = 0.9,
    max = 2.6;
  const at = (v: number) =>
    `${((Math.min(Math.max(v, min), max) - min) / (max - min)) * 100}%`;
  const ticks = [1, 1.5, 2, 2.5];
  return (
    <div className={cx("gauge", danger && "danger")} aria-hidden="true">
      <div className="track">
        <span className="zone liq" style={{ width: at(1) }} />
        <span
          className="zone risk"
          style={{ left: at(1), width: `calc(${at(1.2)} - ${at(1)})` }}
        />
        {ticks.map((t) => (
          <span key={t} className="tick" style={{ left: at(t) }} />
        ))}
        {value !== null && (
          <span
            className={cx("marker", value < 1.2 && "bad")}
            style={{ left: at(value) }}
          />
        )}
      </div>
      <div className="ticks">
        {ticks.map((t) => (
          <span key={t} className={cx(t === 1 && "liq")} style={{ left: at(t) }}>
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
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      id={props.id}
      className={props.className ?? "block wrap"}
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
    approver = wallet === m?.approver,
    supplier = !!wallet && wallet === m?.supplier;
  const can = !!m && !busy;
  const loading = (key: string) => (active === key ? "loading" : undefined);
  const row = (k: string) => view?.rows.find((r: any) => r.key === k);
  const code = (k: string) => assetLabel(m?.assets[k]?.code ?? k);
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
  const role = business
    ? "Business"
    : approver
      ? "Approver"
      : supplier
        ? "Supplier"
        : "Unassigned";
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
  // Connect handler body unchanged; rendered in the hero before a wallet is
  // connected and in the masthead afterwards, so exactly one button exists.
  const connectWallet = () =>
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
    }, "connect");
  // Once connected, the masthead offers it as "Switch wallet"; the accessible
  // name stays "Connect Freighter" for the browser test's role switch.
  const connectButton = (primary: boolean) =>
    primary ? (
      <button
        className={cx("primary", "connect", loading("connect"))}
        disabled={!can}
        onClick={connectWallet}
      >
        Connect Freighter
      </button>
    ) : (
      <button
        className={cx("text", "connect", "switch", loading("connect"))}
        disabled={!can}
        onClick={connectWallet}
        aria-label="Connect Freighter"
        title="Connect Freighter to switch wallet"
      >
        Switch wallet
      </button>
    );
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
        kicker: `Liquidation exposure${routeBlocked ? " · route suspended, payments blocked" : ""}`,
        tone: "bad",
        title: `${view.liquidatable ? "Liquidatable on Blend" : "Blend auction open"}${view.auction ? ", auction active" : ""}.`,
      }
    : routeBlocked
      ? {
          kicker:
            admissionState === "EXPIRED" ? "Route expired" : "Route suspended",
          tone: "bad",
          title: "Supply, approval and payment are blocked onchain.",
        }
      : presentedState?.next === "pay"
        ? {
            kicker: "Step 3 of 3 · Business borrows and pays",
            tone: "",
            title: business
              ? "One approved payment is ready to pay."
              : "An approved payment awaits the business.",
          }
        : presentedState
          ? {
              kicker: "Step 2 of 3 · Approver approves onchain",
              tone: "",
              title: approver
                ? "A prepared payment awaits your approval."
                : "A prepared payment awaits the approver.",
            }
          : session
            ? {
                kicker: "No payment waiting",
                tone: "",
                title: "No supplier payment is waiting.",
              }
            : {
                kicker: "Treasury credit on Blend",
                tone: "",
                title: "Borrow and pay a verified supplier in one transaction.",
              };
  const hfValue =
    view?.oracleUsable && typeof view.health === "bigint"
      ? Number(view.health) / 1e7
      : null;
  const hfBad = !!view?.liquidatable || (hfValue !== null && hfValue < 1.2);
  const reason = (r: string | false) => (r ? r : undefined);
  const step = !presentedState
    ? 0
    : presentedState.next === "pay"
      ? 3
      : presentedState.next === "approve"
        ? 2
        : 0;
  // The presented payment, drawn as a specimen cheque: a pure document. The
  // action for the connected role sits below it (.cq-act), never on the face.
  // Overprints (the blocked stamp, the specimen word) live in the clear band
  // between the payee row and the signature row, so they never cover text.
  const cheque = (p: any | undefined) => {
    const s = presentedState;
    // Before sign-in the cheque shows a labelled example, never user data.
    const sample = !p && !session;
    const expires = Number(p?.payment?.expires ?? 0);
    const sum = p ? big(p.payment?.amount) : sample ? 4500000000n : undefined;
    const asset = p ? codeOf(p.payment?.asset) : code(debt);
    const payee = p ? p.payment?.recipient : sample ? m?.supplier : undefined;
    const attested =
      p &&
      suppliers.some((x) => x.address === p.payment?.recipient && x.active);
    const left = expires - nowSec;
    const revoked = !!p && s?.authorization === "revoked";
    const signed = sample || (!!p && s?.authorization === "approved");
    const stamp = !p
      ? ""
      : routeBlocked
        ? `Blocked · route ${admissionState === "EXPIRED" ? "expired" : "suspended"}`
        : revoked
          ? "Revoked · approval withdrawn"
          : "";
    const invoice = p ? hashShort(p.id) : sample ? "specimen" : "—";
    const payable = !!p && !!s && !routeBlocked && s.next === "pay";
    const approvable = !!p && !!s && !routeBlocked && s.next === "approve";
    return (
      <>
        <section
          className={cx(
            "cheque",
            sample && "sample",
            !p && !sample && "blank",
            stamp && "stamped",
          )}
          aria-label={
            p
              ? "Presented supplier payment"
              : sample
                ? "Example supplier payment"
                : "Specimen supplier payment"
          }
        >
          <div className="cq-face">
            <div className="cq-stub">
              <p className="sr-only">
                {sample ? "Example" : "Specimen"} · testnet · no value
              </p>
              <dl>
                <div className="cq-exp">
                  <dt>{sample ? "Approval lasts" : "Expires in"}</dt>
                  <dd className={cx("countdown", p && expiryTone(left))}>
                    {p
                      ? left < 3600
                        ? `${Math.max(1, Math.floor(left / 60))} min`
                        : until(expires, now).replace(/^in /, "")
                      : sample
                        ? "10 min"
                        : "—"}
                  </dd>
                  {p && <dd className="cq-at">{clock(expires)}</dd>}
                </div>
                <div className="cq-ref">
                  <dt>Reference</dt>
                  <dd>
                    {p
                      ? sourceLabel(p.source)
                      : sample
                        ? "Example, not a payment"
                        : "—"}
                  </dd>
                </div>
              </dl>
              {sample && (
                <p className="cq-specimen" aria-hidden="true">
                  Specimen
                </p>
              )}
            </div>
            <div className="cq-body">
              <div className="cq-top">
                <p className="issuer">
                  Blend Treasury Credit
                  <span>Supplier payment authorization · Stellar testnet</span>
                </p>
                <p className="cq-no">
                  No. <code title={p?.id}>{invoice}</code>
                </p>
              </div>
              <div className="cq-payee">
                <span className="sc">Pay to the order of</span>
                <span className="cq-line">
                  {payee ? (
                    <code title={payee}>{short(payee)}</code>
                  ) : (
                    <span className="ph">An attested supplier</span>
                  )}
                </span>
                {attested && (
                  <span className="cq-ok">
                    <Check />
                    Attested supplier
                  </span>
                )}
                <p className="cq-amount">
                  <b
                    title={
                      sum !== undefined ? `${grouped(sum)} ${asset}` : undefined
                    }
                  >
                    {sum !== undefined ? fixed(sum) : "—"}
                  </b>
                  <small>{asset}</small>
                </p>
              </div>
              <div className="cq-clear">
                {stamp && (
                  <p className="stamp">
                    <span>{stamp}</span>
                  </p>
                )}
                {sample && (
                  <p className="specimen" aria-hidden="true">
                    Specimen
                  </p>
                )}
              </div>
              <div className="cq-foot">
                <p className="cq-drawn">
                  <span className="sc">Drawn on</span>
                  <span>
                    Blend V2 pool <code>{short(m?.contracts.pool ?? "")}</code>
                  </span>
                  <span>
                    New {asset} borrow against {code("collateral")} collateral
                  </span>
                </p>
                <div className={cx("attest", signed ? "signed" : "open")}>
                  <p className="attest-line">
                    {signed ? (
                      <>
                        <Check />
                        <span className="sc">Approved onchain</span>
                      </>
                    ) : (
                      <span className="sr-only">
                        {revoked ? "Approval revoked" : "Not yet approved"}
                      </span>
                    )}
                  </p>
                  <p className="attest-cap">
                    {signed ? "Signed by approver" : "Awaiting approver"}{" "}
                    <code>{approverName}</code>
                  </p>
                </div>
              </div>
              <p className="micr" aria-hidden="true">
                <i>⑆</i>
                <span>{invoice}</span>
                <i>⑆</i>
                <span>{short(m?.contracts.controller ?? "")}</span>
                <i>⑈</i>
              </p>
            </div>
          </div>
        </section>
        <div className="cq-act">
          {!wallet ? (
            <div className="cq-cta">
              {connectButton(true)}
              <p className="cq-note">
                Freighter on Stellar testnet; nothing is signed until you
                confirm.
              </p>
            </div>
          ) : payable && business ? (
            <div className="cq-cta">
              <button
                className={cx("primary", "present", loading(`pay:${p.id}`))}
                disabled={!can || !business}
                onClick={() => payPayment(p)}
              >
                Borrow and pay supplier atomically
              </button>
              <p className="cq-note">
                Blend lends; the supplier is paid in one transaction.
              </p>
            </div>
          ) : approvable && approver ? (
            <div className="cq-cta">
              <button
                className={cx("primary", "present", loading(`approve:${p.id}`))}
                disabled={!can || !approver}
                onClick={() => approvePayment(p)}
              >
                Approve exact onchain payment
              </button>
              <p className="cq-note">The business then borrows and pays.</p>
            </div>
          ) : payable ? (
            <Locked>
              Business <code>{businessName}</code> borrows and pays in one
              atomic transaction
            </Locked>
          ) : approvable ? (
            <Locked>
              Approver <code>{approverName}</code> approves the exact amount
            </Locked>
          ) : p && routeBlocked ? (
            <Locked>
              The business signs once the approver renews the route.
            </Locked>
          ) : !p && session ? (
            <p className="cq-note">
              Prepare an exact payment below; it is presented here.{" "}
              <a href="#new-payment">New payment</a>
            </p>
          ) : null}
        </div>
      </>
    );
  };
  const others = payments.length - (presented ? 1 : 0);
  const day = (seconds: unknown) =>
    new Date(Number(seconds) * 1000).toLocaleDateString("en-GB", {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    });
  // Display only: the public monitor's count, else the signed-in incident list.
  const openIncidents: number | undefined =
    typeof connector?.monitor?.openIncidents === "number"
      ? connector.monitor.openIncidents
      : session
        ? incidents.filter((i) => i.status !== "RESOLVED").length
        : undefined;
  const checks = [
    {
      label: "Route admission",
      bad: admissionTone === "bad",
      value:
        (
          {
            APPROVED_TESTNET: "Approved",
            EXPIRED: "Expired",
            "SUSPENDED / NOT APPROVED": "Suspended",
          } as Record<string, string>
        )[admissionState] ?? "Unavailable",
      note: admission
        ? admission.active
          ? `testnet only, to ${day(admission.expires_at)}`
          : "payments blocked"
        : undefined,
    },
    {
      label: "Application",
      bad: !!view?.config.paused,
      value: view
        ? view.config.paused
          ? "Borrowing paused"
          : "Borrowing open"
        : "Unavailable",
      note: undefined,
    },
    {
      label: "Pool",
      bad: !!view && !poolActive,
      value: view ? (poolActive ? "Active" : "Restricted") : "Unavailable",
      note: undefined,
    },
    {
      label: "Oracle",
      bad: !!view && !view.oracleUsable,
      value: view ? (view.oracleUsable ? "Usable" : "Stale or missing") : "Unavailable",
      note: undefined,
    },
    {
      label: "Liquidation",
      bad: !!view?.liquidatable || !!view?.auction,
      value: !view?.oracleUsable
        ? "Unavailable"
        : view.liquidatable
          ? "Eligible"
          : "Not eligible",
      note: view?.auction
        ? "auction active"
        : view?.auctionError
          ? "auction read unavailable"
          : undefined,
    },
    {
      label: "Issuer custody",
      bad: !!view && !view.custodyAuthorization.every(Boolean),
      value: view
        ? view.custodyAuthorization.every(Boolean)
          ? "Authorized"
          : "Revoked"
        : "Unavailable",
      note: undefined,
    },
    {
      label: "Incidents",
      bad: !!openIncidents,
      value:
        openIncidents === undefined
          ? "Unknown"
          : openIncidents
            ? `${openIncidents} open`
            : "None open",
      note: undefined,
    },
  ];
  const abnormal = checks.filter((c) => c.bad);
  const statusLine = !view
    ? "Status checks unavailable while chain reads are down"
    : abnormal.length
      ? "Other checks"
      : routeOpen
        ? `All systems normal · route approved to ${day(admission.expires_at)}`
        : "All systems normal";
  const allManual =
    payments.length > 0 &&
    payments.every((p) => p.source === "manual-unverified-payable");
  const regCodes = new Set(payments.map((p) => codeOf(p.payment?.asset)));
  const regUnit = regCodes.size === 1 ? [...regCodes][0] : "";
  const debtRows = (["usd", "usdt"] as const).filter(
    (k) => typeof row(k)?.debt === "bigint" && row(k)!.debt > 0n,
  );
  // Display only: one payee for every row collapses the Payee column.
  const payees = new Set(payments.map((p) => p.payment?.recipient ?? ""));
  const onePayee = payees.size === 1 ? [...payees][0] : "";
  // Display only: expiry colour. Neutral, amber under two minutes, oxblood once expired.
  const expiryTone = (left: number) =>
    left <= 0 ? "expired" : left < 120 ? "soon" : undefined;
  // Display only: the mobile sticky action shows while the presented cheque is
  // scrolled out of view and the position ledger below it is still on screen.
  const [stick, setStick] = useState(false);
  useEffect(() => {
    const cq = document.querySelector(".cheque"),
      ov = document.querySelector(".hero .ledger");
    if (!cq || !ov || typeof IntersectionObserver === "undefined") return;
    let cqIn = true,
      ovIn = true;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries)
          if (e.target === cq) cqIn = e.isIntersecting;
          else ovIn = e.intersectionRatio >= 0.25;
        setStick(ovIn && !cqIn);
      },
      { rootMargin: "-100px 0px 0px 0px", threshold: [0, 0.25, 0.5, 1] },
    );
    io.observe(cq);
    io.observe(ov);
    return () => {
      io.disconnect();
      setStick(false);
    };
  }, [presented?.id, wallet, session]);
  const hfNote = !view?.oracleUsable
    ? "Oracle or pool reads unavailable."
    : view.liquidatable
      ? "Liquidatable on Blend."
      : view.health === null
        ? "No debt. Not liquidatable."
        : "Liquidation below 1.00";
  return (
    <div className={cx("shell", stick && "stick")}>
      <header className={cx("mast", wallet && "has-who")}>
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
            {wallet ? (
              <>
                <span
                  className="acct"
                  title={`${wallet} · ${session ? `signed in as ${session.role}` : "not signed in to the private workflow"}`}
                >
                  <i className={cx("dot", session && "on")} aria-hidden="true" />
                  <span className="m-sr">
                    <span className="sr-only">Wallet role: </span>
                    {role}
                  </span>
                  <code>{short(wallet)}</code>
                  <span className="sr-only">
                    {" "}
                    API role: {session?.role ?? "Not signed in"}
                  </span>
                </span>
                {!session && (
                  <button
                    className={cx("sm", "primary", "signin", loading("login"))}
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
                )}
                <span className="acct-sep" aria-hidden="true" />
                {connectButton(false)}
              </>
            ) : null}
          </div>
        </div>
      </header>
      <main>
        <div className="notice wrap" role="note">
          <div className="notice-text">
            <p>
              <strong>Stellar testnet prototype.</strong>{" "}
              <span className="long">
                Synthetic tokens with no security backing; not real USDC or
                USDT0.
              </span>
              <span className="short">Synthetic tokens only.</span>
            </p>
            <details>
              <summary>Details</summary>
              <p>
                <strong>Production routes blocked.</strong> SIMTBILL, SIMUSDC and
                SIMUSDT0 are synthetic. The pool runs the official Blend V2 WASM;
                backstop data and lending capital are fixtures.{" "}
                {redstone
                  ? "Prices relay RedStone mainnet USTRY, USDC and USDT0 observations through a testnet publisher. SIMTBILL tracks the USTRY reference; this does not provide token backing or direct RedStone verification on testnet."
                  : "Prices are synthetic fixtures."}{" "}
                No formally eligible security, real USDC/USDT0 route or issuer
                agreement is established. SIMTBILL is the demo label for the
                SIMRWA asset shown in Freighter.
              </p>
            </details>
          </div>
          <p
            className={cx("sync", !view && "bad")}
            title={view ? `Ledger ${Number(view.ledger).toLocaleString("en-US")}` : undefined}
          >
            <i className="dot" aria-hidden="true" />
            <span className={cx(view && "m-sr")}>
              {view
                ? "Live reads"
                : "Reads unavailable; borrowing estimates disabled"}
            </span>
            <span className={cx(view && "sr-only")}>
              Last successful refresh:{" "}
              {lastSuccess ? utc(lastSuccess) : "Unavailable"}
            </span>
          </p>
        </div>
        {wallet && !business && !approver && !supplier && (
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
                  title={tx.hash}
                >
                  <span aria-hidden="true">
                    {tx.hash.slice(0, 6)}…{tx.hash.slice(-6)}
                  </span>
                  <span className="sr-only">{tx.hash}</span>
                </a>{" "}
                <button
                  className="text copy"
                  onClick={() => navigator.clipboard?.writeText(tx.hash)}
                >
                  Copy<span className="sr-only"> transaction hash</span>
                </button>
                {tx.stage === "pending" &&
                  " Confirmation is unknown; do not resubmit."}
              </span>
              <button
                className={cx("sm", loading("recheck"))}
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

        {/* Tier 1, the desk: the presented payment, the position and the register. */}
        <section id="overview" aria-labelledby="overview-title">
          <div className={cx("hero wrap", hfBad && "danger")}>
            <div className="hf-mini">
              <p>
                Health factor{" "}
                <b className={cx(hfBad && "bad")} title={health}>
                  {hfValue !== null ? fixed(view.health) : "—"}
                </b>
              </p>
              <p className={cx(view?.liquidatable && "bad")}>{hfNote}</p>
            </div>
            <div className="present">
              <p className="kicker-row">
                <span className={cx("kicker", hero.tone)}>{hero.kicker}</span>
                {others > 0 && (
                  <a className="after" href="#payments">
                    {others} {presented ? "more " : ""}payment
                    {others === 1 ? "" : "s"} in the register
                  </a>
                )}
              </p>
              <h1 id="overview-title">{hero.title}</h1>
              {cheque(presented)}
              {!session && (
                <ol className="flow" aria-label="How a payment moves">
                  {(
                    [
                      ["Prepare the exact payment", "Either party, signed in"],
                      ["Approver approves it onchain", "Exact amount and payee"],
                      ["Business borrows and pays", "One atomic transaction"],
                    ] as const
                  ).map(([what, who], i) => (
                    <li
                      key={what}
                      className={cx(
                        step > i + 1 && "done",
                        step === i + 1 && "current",
                      )}
                    >
                      <span className="n">{i + 1}</span>
                      <span>
                        {what}
                        <small>{who}</small>
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
            <aside className="statement" aria-label="Position">
              <p className="label">Health factor</p>
              <p className={cx("hf", hfBad && "bad")} title={health}>
                {hfValue !== null ? fixed(view.health) : "—"}
              </p>
              <Gauge value={hfValue} danger={hfBad} />
              <p className={cx("hf-note", view?.liquidatable && "bad")}>
                {hfNote}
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
                    {(debtRows.length ? debtRows : [debt]).map((k) => (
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
                      {row(debt)?.apr === undefined ? (
                        "—"
                      ) : (
                        <>
                          {ratePct(row(debt)?.apr).replace(/%$/, "")}
                          <small>%</small>
                        </>
                      )}
                    </span>
                  </dd>
                </div>
              </dl>
              {/* System status closes the ledger: abnormal checks as ruled
                  rows, then one expandable row with every check. */}
              <section className="checks" aria-label="System status">
                {abnormal.length > 0 && (
                  <dl className="cells abnormal">
                    {abnormal.map((c) => (
                      <Cell key={c.label} label={c.label} value={c.value} note={c.note} tone="bad" />
                    ))}
                  </dl>
                )}
                <details className="status">
                  <summary>
                    {!abnormal.length && view && <Check />}
                    <span className="status-text">{statusLine}</span>
                    <span className="sr-only">
                      {" "}
                      · Application pause:{" "}
                      {view ? String(view.config.paused) : "Unavailable"}
                    </span>
                  </summary>
                  <dl className="cells">
                    {checks.map((c) => (
                      <Cell
                        key={c.label}
                        label={c.label}
                        value={c.value}
                        note={c.note}
                        tone={c.bad ? "bad" : undefined}
                      />
                    ))}
                  </dl>
                </details>
              </section>
            </aside>
          </div>
        </section>

        <Section
          id="payments"
          title="Payment register"
          lede={
            onePayee ? (
              <>
                All to <code title={onePayee}>{short(onePayee)}</code>
              </>
            ) : undefined
          }
        >
          <div className={cx("register", onePayee && "one-payee")}>
            <div className="register-head" aria-hidden="true">
              <span>Invoice</span>
              <span className="num">Amount{regUnit ? `, ${regUnit}` : ""}</span>
              <span>Status</span>
              <span className="num">Action</span>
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
              const reconcile = p.history
                ?.filter((h: any) => h.hash)
                .slice(-1)
                .map((h: any) => (
                  <button
                    key={h.hash}
                    className={cx(
                      next === "reconcile" ? "primary sm" : "sm",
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
                    Reconcile<span className="sr-only"> submitted payment</span>
                  </button>
                ));
              const awaiting =
                !paid && !revoked && next === "approve" && !approver
                  ? "Awaiting approver"
                  : !paid && next === "pay" && !business
                    ? "Awaiting business"
                    : "";
              // Display only: one visible action per row; the explorer link
              // takes the slot when there is nothing to do, else moves to details.
              const acting =
                (next === "approve" && approver) ||
                (next === "pay" && business) ||
                next === "reconcile";
              const txLink = lastTx && (
                <a
                  className="txlink"
                  href={`${explorer}/tx/${lastTx.hash}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {{
                    approve_payment: "Approval",
                    revoke_payment: "Revocation",
                  }[lastTx.action as string] ?? "Payment"}
                  <span className="sr-only"> transaction</span>{" "}
                  <span aria-hidden="true">↗</span>
                </a>
              );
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
                      <code className="hash" title={`${p.id} · ${sourceLabel(p.source)}`}>
                        <span aria-hidden="true">{hashShort(p.id)}</span>
                        <span className="sr-only">{p.id}</span>
                      </code>
                      {!allManual && <small> {sourceLabel(p.source)}</small>}
                      {!onePayee && (
                        <small className="c-payee">
                          <span className="sr-only">Payee </span>
                          <code title={p.payment?.recipient}>
                            {short(p.payment?.recipient ?? "")}
                          </code>
                        </small>
                      )}
                    </div>
                    <div className="c-amt">
                      {sum !== undefined ? (
                        <Amount
                          value={sum}
                          unit={regUnit ? undefined : codeOf(p.payment?.asset)}
                        />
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
                        <span className={cx("badge", state.badge[1], paid && "paid")}>
                          {state.badge[0]}
                        </span>
                      </span>
                      <small
                        className={cx(
                          "when",
                          !paid && !revoked && expiryTone(expires - nowSec),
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
                    className="steps sr-only"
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
                    {awaiting && (
                      <span className="awaiting">
                        <Lock />
                        {awaiting}
                      </span>
                    )}
                    {!paid && (
                      <button
                        className={cx(
                          next === "approve" && "primary sm",
                          loading(`approve:${p.id}`),
                          (!approver || next !== "approve") && "sr-only",
                        )}
                        tabIndex={approver && next !== "approve" ? -1 : undefined}
                        disabled={!can || !approver}
                        onClick={() => approvePayment(p)}
                      >
                        Approve<span className="sr-only"> exact onchain payment</span>
                      </button>
                    )}
                    {!paid && (
                      <button
                        className={cx(
                          next === "pay" && "primary sm",
                          loading(`pay:${p.id}`),
                          (!business || next !== "pay") && "sr-only",
                        )}
                        tabIndex={business && next !== "pay" ? -1 : undefined}
                        disabled={!can || !business}
                        onClick={() => payPayment(p)}
                      >
                        Borrow and pay<span className="sr-only"> supplier atomically</span>
                      </button>
                    )}
                    {next === "reconcile" && reconcile}
                    {!acting && !awaiting && txLink}
                  </div>
                  <details className="more">
                    <summary title="Exact payment fields">
                      <span className="sr-only">
                        Details for {hashShort(p.id)}
                      </span>
                    </summary>
                    <div className="more-in">
                      <pre aria-label="Exact payment fields">{pretty(p.payment)}</pre>
                      <div className="actions">
                        {(acting || awaiting) && txLink}
                        {next !== "reconcile" && reconcile}
                        {!paid && (
                          <button
                            className={cx(
                              "destructive",
                              "sm",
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
                      </div>
                    </div>
                  </details>
                </article>
              );
            })}
          </div>
          <details className="how">
            <summary>How approvals work</summary>
            <p>
              Approval expires after ten minutes. Accounting changes require
              explicit onchain revocation; opaque/manual references are
              unverified payables.
            </p>
          </details>
        </Section>

        {/* Tier 2, operations: denser, quieter, two columns where it helps. */}
        <div className="operations wrap">
          <p className="tier">
            <span>Operations</span>
          </p>
          <div className="pair">
            <section className="unit" aria-labelledby="suppliers-title">
              <header className="block-head">
                <h2 id="suppliers-title">Supplier verification</h2>
                <p>Approver attests</p>
              </header>
              <label className="field">
                Supplier wallet
                <input
                  className="mono"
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
                <Locked>
                  Approver <code>{approverName}</code> attests suppliers
                </Locked>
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
                          className="text"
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
                {suppliers.length ? "" : "No supplier records. "}A wallet attestation does not automatically prove invoice
                delivery.
              </p>
            </section>
            <section
              className="unit"
              id="new-payment"
              aria-labelledby="new-payment-title"
            >
              <header className="block-head">
                <h2 id="new-payment-title">New payment</h2>
                <p>Either party, signed in</p>
              </header>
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
              <p className="note">
                Pays <code>{short(recipient)}</code> in {code(debt)}.{" "}
                <a href="#debt-asset">Change debt asset</a>
              </p>
            </section>
          </div>

          <Section
            id="position"
            className="block t2"
            title="Collateral and debt"
          >
            {!business && (
              <Locked>
                Business <code>{businessName}</code> supplies, withdraws and
                repays.
              </Locked>
            )}
            <div className="panels">
              <div className="panel">
                <div className="panel-head">
                  <h3>Collateral</h3>
                  <span className="tag">{code("collateral")}</span>
                </div>
                <div className="fill">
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
                  </label>
                  <div className={cx("actions", !business && "bare")}>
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
                      Withdraw<span className="sr-only"> through Blend health checks</span>
                    </button>
                  </div>
                </div>
                <p className="field-hint">Also used as the debit limit when repaying.</p>
                <div className="simulate">
                  <span className="kv-line">
                    Indicative withdrawable{" "}
                    <Amount
                      value={row("collateral")?.indicativeWithdrawable ?? undefined}
                      unit={code("collateral")}
                    />
                  </span>
                  <button
                    className={cx("text", loading("simulate"))}
                    disabled={!can}
                    onClick={() =>
                      run(async () => {
                        setWithdrawQuote(undefined);
                        const received = await read(m!, "treasury", "withdraw", {
                          amount: amount(value),
                        });
                        setWithdrawQuote(
                          `${format(received)} ${code("collateral")} would be returned at ${new Date().toISOString()}; no transaction submitted. Re-simulate before signing.`,
                        );
                      }, "simulate")
                    }
                  >
                    Simulate requested withdrawal
                  </button>
                </div>
                {withdrawQuote && (
                  <p className="note" role="note">
                    Requested withdrawal simulation: {withdrawQuote}
                  </p>
                )}
                <p className="note setup-line">
                  <button
                    className={cx("text", "setup", loading("trust"), !business && !supplier && "sr-only")}
                    disabled={!can || (!business && !supplier)}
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
                </p>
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
                <p className="fig">
                  <span className="fig-label">Accrued debt</span>
                  <Amount value={row(debt)?.debt} unit={code(debt)} />
                </p>
                <dl className="kv">
                  <dt>Repayment debit limit</dt>
                  <dd>
                    <span className="amt" title={value || undefined}>
                      {(() => {
                        // Display only: the typed limit, grouped to 2 dp when it parses.
                        try {
                          return fixed(amount(value));
                        } catch {
                          return value || "—";
                        }
                      })()}
                      <small>{code(debt)}</small>
                    </span>
                  </dd>
                  <dt>Indicative available credit</dt>
                  <dd>
                    <Amount
                      value={row(debt)?.indicativeAvailable ?? undefined}
                      unit={code(debt)}
                    />
                  </dd>
                </dl>
                <div className={cx("actions", !business && "bare")}>
                  <button
                    className={cx("primary", loading("repay"), !business && "sr-only")}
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
                    Repay accrued debt
                    <span className="sr-only"> (amount is debit limit)</span>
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
                    const [name, note] = assetLabel(m?.assets[k]?.label ?? k).split(" — ");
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
              <p>Blend health-checks every withdrawal.</p>
              <p>
                The debt asset applies to repayment and to newly prepared
                supplier payments. Interest accrues on Blend.
              </p>
              <p>
                Health factor: Blend may auction the position below 1.00; the
                band from 1.00 to 1.20 marks the approach to liquidation.
              </p>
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

          <Section id="route" className="block t2" title="Route and incidents">
            <div className="split">
              <div className="split-main">
                <dl className="facts ops">
                  <dt>Route admission</dt>
                  <dd>
                    <b className={cx(admissionTone === "bad" && "bad")} title={admissionState}>
                      {(
                        {
                          APPROVED_TESTNET: "Approved for testnet",
                          EXPIRED: "Expired",
                          "SUSPENDED / NOT APPROVED": "Suspended",
                        } as Record<string, string>
                      )[admissionState] ?? "Unavailable"}
                    </b>
                    {admission && BigInt(admission.expires_at) > 0n && (
                      <span className="sub">
                        {" "}
                        · {admission.active ? "expires" : "last expiry"}{" "}
                        {utc(Number(admission.expires_at) * 1000)} (
                        {until(admission.expires_at, now)})
                      </span>
                    )}
                  </dd>
                  <dt>Token agent</dt>
                  <dd>
                    <code>{short(m?.agent ?? "")}</code>
                    <span className="sub"> · native token-admin powers</span>
                  </dd>
                  <dt>Issuer custody</dt>
                  <dd>
                    {view && view.custodyAuthorization.every(Boolean) ? (
                      <b>Authorized ×3</b>
                    ) : (
                      <span className="inline-list">
                        {custody.map((name, i) => (
                          <span key={name}>
                            {name}:{" "}
                            <b className={cx(view && !view.custodyAuthorization[i] && "bad")}>
                              {view
                                ? view.custodyAuthorization[i]
                                  ? "authorized"
                                  : "revoked"
                                : "Unavailable"}
                            </b>
                          </span>
                        ))}
                      </span>
                    )}
                    {view && view.custodyAuthorization.every(Boolean) && (
                      <span className="sub"> · {custody.join(", ").toLowerCase()}</span>
                    )}
                  </dd>
                </dl>
                <details className="how">
                  <summary>Details</summary>
                  <p>
                    Expiring route admission gates supply, approval and payment
                    onchain. Technical testnet admission:{" "}
                    {(
                      {
                        APPROVED_TESTNET: "approved for testnet",
                        EXPIRED: "expired",
                        "SUSPENDED / NOT APPROVED": "suspended or not approved",
                      } as Record<string, string>
                    )[admissionState] ?? "unavailable"}
                    . This is not legal or institutional approval.
                  </p>
                  <p>
                    Authorized token agent <code>{short(m?.agent ?? "")}</code>.
                    Original issuer remains part of the asset identity. The agent has
                    native token-admin powers.
                  </p>
                  <p>
                    Current issuer custody permissions. Revoked custody blocks new app
                    borrowing; business receipt revocation blocks withdrawals. The
                    pinned release accepts prices up to 24 hours old.
                  </p>
                </details>
                <h3 className="list-title">Issuer incidents</h3>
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
                        {i.status === "RESOLVED" ? "Resolved" : i.status === "OPEN" ? "Open" : i.status}
                      </span>
                      {i.openedAt && <small>Observed {utc(i.openedAt)}</small>}
                      {i.ledger && (
                        <small>
                          Ledger {Number(i.ledger).toLocaleString("en-US")}
                        </small>
                      )}
                      {i.amount && (
                        <small>
                          {units(i.amount)} {code("collateral")}
                        </small>
                      )}
                    </header>
                    <p>
                      Pool loss attribution: <b>{i.lossAttribution}</b>.{" "}
                      <span className="sub">
                        Recording an incident does not forgive debt or repair Blend
                        accounting.
                      </span>
                    </p>
                    <div className={cx("actions", !approver && !i.hash && "bare")}>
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
                          Record incident resolution
                          <span className="sr-only"> (does not reactivate)</span>
                        </button>
                      )}
                      {i.status !== "RESOLVED" && approver && (
                        <small>Does not reactivate the route.</small>
                      )}
                      {i.hash && (
                        <a
                          className="txlink"
                          href={`${explorer}/tx/${i.hash}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Issuer transaction <span aria-hidden="true">↗</span>
                        </a>
                      )}
                    </div>
                    <details>
                      <summary>Incident record and snapshots</summary>
                      <pre>{pretty(i)}</pre>
                    </details>
                  </article>
                ))}
              </div>
              <div className="panel controls">
                <div className="panel-head">
                  <h3>Approver controls</h3>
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
                  <>
                    <Locked>
                      Only approver <code>{approverName}</code> can change the
                      route.
                    </Locked>
                    <details className="how">
                      <summary>Details</summary>
                      <p>
                        Approver <code>{approverName}</code> approves, renews or
                        suspends the route, records incident resolutions (recording
                        does not reactivate the route) and can pause new app
                        borrowing.
                      </p>
                    </details>
                  </>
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
                    Approve or renew<span className="sr-only"> testnet route</span>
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
            </div>
          </Section>

          <div className="pair">
            <Section id="monitoring" className="block t2" title="Monitoring">
              <dl className="facts ops">
                <dt>Auction</dt>
                <dd>
                  {view?.auction ? (
                    <b className="bad">Active on Blend</b>
                  ) : view?.auctionError ? (
                    <>
                      Read unavailable
                      <span className="sub"> · {view.auctionError}</span>
                    </>
                  ) : view ? (
                    "None"
                  ) : (
                    "Unavailable"
                  )}
                </dd>
                {redstone && <dt>Reference prices</dt>}
                {redstone && (
                  <dd>
                    <div aria-label="RedStone reference prices" className="prices">
                      <dl>
                        {(
                          [
                            ["collateral", "USTRY"],
                            ["usd", "USDC"],
                            ["usdt", "USDT0"],
                          ] as const
                        ).map(([key, symbol]) => {
                          const row = view?.rows.find((r: any) => r.key === key);
                          return (
                            <div key={key}>
                              <dt>
                                {symbol}
                                <span className="sr-only">:</span>
                              </dt>{" "}
                              <dd>
                                {row?.price
                                  ? `$${(Number(row.price.price) / 10 ** Number(view.oracleDecimals)).toFixed(7)}`
                                  : "Unavailable"}
                              </dd>
                            </div>
                          );
                        })}
                      </dl>
                      <p className="relay">
                        <strong>RedStone reference prices</strong> · Relay
                        observation:{" "}
                        <span className="ts">
                          {view?.rows[0]?.price
                            ? new Date(
                                Number(view.rows[0].price.timestamp) * 1000,
                              ).toISOString()
                            : "Unavailable"}
                          .
                        </span>
                      </p>
                    </div>
                  </dd>
                )}
                <dt>Unattended monitoring</dt>
                <dd>
                  <b>
                    {connector?.monitor?.available
                      ? "Available"
                      : "Unavailable / not yet run"}
                  </b>
                  <span className="sub">
                    {" "}
                    · last success{" "}
                    {connector?.monitor?.lastSuccess
                      ? Number.isNaN(Date.parse(connector.monitor.lastSuccess))
                        ? String(connector.monitor.lastSuccess)
                        : utc(connector.monitor.lastSuccess)
                      : "not yet run"}{" "}
                    · open incidents {connector?.monitor?.openIncidents ?? "unknown"}
                  </span>
                </dd>
                <dt>Backend monitoring</dt>
                <dd>
                  <b>{monitor?.available ? "Available" : "Unavailable"}</b>
                  {monitor?.lastSuccess &&
                    monitor.lastSuccess !== connector?.monitor?.lastSuccess && (
                      <span className="sub"> · last success {monitor.lastSuccess}</span>
                    )}
                </dd>
              </dl>
              {connector?.maintenanceFailure && (
                <p role="note" className="warnline">
                  Last monitoring failure: {connector.maintenanceFailure.at} —{" "}
                  {connector.maintenanceFailure.error}
                </p>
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
                  Observe and maintain<span className="sr-only"> demo now</span>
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
                <summary>Details</summary>
                <p>
                  Auctions are externally created and filled on Blend. This
                  controller cannot restrict pool-wide liquidators or override an
                  auction. A liquidator may acquire pool positions before any
                  withdrawal; issuer permission requirements remain an admission
                  blocker.
                </p>
                {view?.auction && <pre aria-label="Auction record">{pretty(view.auction)}</pre>}
                <pre aria-label="Pool reserve factors, indices and oracle observations">
                  {view ? pretty(view) : "Unavailable"}
                </pre>
              </details>
            </Section>
            <section className="unit block t2" aria-labelledby="deployment-title">
              <header className="block-head">
                <h2 id="deployment-title">Deployment</h2>
              </header>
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
                          {short(id)} <span aria-hidden="true">↗</span>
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
          </div>
        </div>
      </main>
      <footer className="foot">
        <div className="wrap foot-in">
          <p>
            {view
              ? `Testnet synced · ledger ${Number(view.ledger).toLocaleString("en-US")} · refreshes every 15 s`
              : lastSuccess
                ? "Testnet reads failing"
                : "Connecting to testnet"}
          </p>
          <p>
            Stellar testnet prototype. Synthetic tokens
            {redstone ? "" : ", prices"}, backstop and liquidity; no production
            readiness is claimed.
          </p>
          <p>
            <a href="/submission.html">
              Architecture, walkthrough and evidence →
            </a>
          </p>
        </div>
      </footer>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
