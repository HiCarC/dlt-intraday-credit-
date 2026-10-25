import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import * as S from "@stellar/stellar-sdk";
import {
  connect,
  read,
  transact,
  amount,
  format,
  short,
  pretty,
  decode,
  names,
  type Deployment,
  type Kind,
} from "./chain";
import "./style.css";
type Screen =
  | "Treasury"
  | "Supplier payment"
  | "Liquidation"
  | "Issuer / admin";
const screens: Screen[] = [
  "Treasury",
  "Supplier payment",
  "Liquidation",
  "Issuer / admin",
];
function App() {
  const [d, setD] = useState<Deployment>();
  const [loadError, setLoadError] = useState("");
  const [screen, setScreen] = useState<Screen>("Treasury");
  const [wallet, setWallet] = useState(""),
    [busy, setBusy] = useState(false),
    [result, setResult] = useState(""),
    [hash, setHash] = useState("");
  const [state, setState] = useState<any>({}),
    [supplier, setSupplier] = useState(""),
    [value, setValue] = useState("100"),
    [ref, setRef] = useState(""),
    [liq, setLiq] = useState("liquidator");
  const [adminTarget, setAdminTarget] = useState(""),
    [claw, setClaw] = useState("100");
  useEffect(() => {
    fetch("/deployment.json")
      .then((r) => {
        if (!r.ok)
          throw new Error(
            "Run pnpm deploy:testnet to create the interactive testnet deployment.",
          );
        return r.json();
      })
      .then((x) => {
        setD(x);
        setSupplier(x.addresses.supplier);
        setAdminTarget(x.contracts.credit);
        setRef(randomRef());
      })
      .catch((e) => setLoadError(e.message));
  }, []);
  async function refresh() {
    if (!d) return;
    const entries = await Promise.all(
      [
        ["position", "position", { borrower: d.addresses.borrower }],
        ["custody", "custody_status", {}],
        ["nav", "nav_status", {}],
        ["config", "config", {}],
        ["available", "max_borrowable", { borrower: d.addresses.borrower }],
        ["health", "health_factor_bps", { borrower: d.addresses.borrower }],
        ["value", "collateral_value", { borrower: d.addresses.borrower }],
        ["liquidator", "liquidator_status", { liquidator: d.addresses[liq] }],
      ].map(async ([key, method, args]) => {
        try {
          return [
            key,
            await read(d, "credit", method as string, args as object),
          ];
        } catch (e) {
          return [key, { error: decode(e) }];
        }
      }),
    );
    setState(Object.fromEntries(entries));
  }
  useEffect(() => {
    refresh().catch((e) => setResult(decode(e)));
  }, [d, liq]);
  async function work(fn: () => Promise<unknown>) {
    setBusy(true);
    setHash("");
    setResult("Waiting for wallet / network…");
    try {
      const r: any = await fn();
      if (r?.hash) {
        setHash(r.hash);
        setResult("Confirmed on Stellar Testnet.");
        await refresh();
      } else setResult(typeof r === "string" ? r : pretty(r));
    } catch (e) {
      setResult(decode(e));
    } finally {
      setBusy(false);
    }
  }
  async function action(
    role: string,
    kind: Kind | "collateral",
    method: string,
    args: object = {},
    raw?: S.xdr.ScVal[],
  ) {
    if (!d) return;
    await work(() =>
      transact(d, wallet, d.addresses[role], kind, method, args, raw),
    );
  }
  const p = state.position ?? {},
    custody = state.custody ?? {};
  const nav = {
    ...state.nav,
    latest: state.nav?.latest?.values?.[0],
    accepted: state.nav?.accepted?.values?.[0],
  };
  function metric(label: string, v: unknown) {
    return (
      <div className="metric">
        <span>{label}</span>
        <strong>
          {v && typeof v === "object" ? "Unavailable" : format(v)}
        </strong>
      </div>
    );
  }
  function moneyAction(method: string) {
    if (!d) return;
    action("borrower", "credit", method, {
      borrower: d.addresses.borrower,
      amount: amount(value),
    }).catch((e) => setResult(decode(e)));
  }
  function safe(fn: () => void) {
    try {
      fn();
    } catch (e) {
      setResult(decode(e));
    }
  }
  function issuerAuth(target: string, authorized: boolean) {
    safe(() =>
      action("rwaIssuer", "collateral", "set_authorized", {}, [
        S.nativeToScVal(target, { type: "address" }),
        S.nativeToScVal(authorized),
      ]),
    );
  }
  if (!d)
    return (
      <main>
        <h1>PermissionedRWA Credit</h1>
        <p>{loadError || "Loading testnet configuration…"}</p>
      </main>
    );
  return (
    <div className="shell">
      <aside>
        <div className="brand">
          P<span> / </span>RWA
        </div>
        <p className="eyebrow">PERMISSIONED CREDIT</p>
        <nav>
          {screens.map((s, i) => (
            <button
              key={s}
              className={screen === s ? "selected" : ""}
              onClick={() => setScreen(s)}
            >
              <small>0{i + 1}</small>
              {s}
            </button>
          ))}
        </nav>
        <div className="sidebar-note">
          <span className="dot" /> Stellar testnet
          <br />
          <small>Mock assets. Real authorization checks.</small>
        </div>
      </aside>
      <main>
        <header>
          <div>
            <p className="eyebrow">HACKMERIDIAN · ARCHITECTURE DEMO</p>
            <h1>{screen}</h1>
          </div>
          <button
            disabled={busy}
            onClick={() =>
              work(async () => {
                const address = await connect(d);
                setWallet(address);
                return `Connected ${address}`;
              })
            }
          >
            {wallet ? short(wallet) : "Connect Freighter"} ↗
          </button>
        </header>
        <div className="notice">
          <b>TESTNET ONLY</b> Mock RWA + Mock USD. No real issuer integration,
          approval, or guaranteed liquidation liquidity.
        </div>
        <section className="identity">
          <span>
            Fixed borrower <code>{short(d.addresses.borrower)}</code>
          </span>
          <span>
            Vault{" "}
            <a
              href={`https://stellar.expert/explorer/testnet/contract/${d.contracts.credit}`}
              target="_blank"
              rel="noreferrer"
            >
              {short(d.contracts.credit)} ↗
            </a>
          </span>
          <button
            className="text"
            disabled={busy}
            onClick={() =>
              work(async () => {
                await refresh();
                return "State refreshed from RPC.";
              })
            }
          >
            Refresh ↻
          </button>
        </section>
        {screen === "Treasury" && (
          <>
            <div className="metrics">
              {metric("Recorded collateral · RWA", p.collateral_amount)}
              {metric("Actual vault balance · RWA", custody.actual)}
              {metric("Collateral value · Mock USD", state.value)}
              {metric("Outstanding debt · Mock USD", p.debt_amount)}
              {metric("Available credit · Mock USD", state.available)}
              {metric("Recorded loss · RWA", p.collateral_loss_amount)}
            </div>
            <div className="two">
              <section className="panel">
                <h2>Position controls</h2>
                <label>
                  Amount
                  <input
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                    inputMode="decimal"
                  />
                </label>
                <div className="actions">
                  {[
                    ["Deposit RWA", "deposit_collateral"],
                    ["Withdraw RWA", "withdraw_collateral"],
                    ["Repay Mock USD", "repay"],
                  ].map(([label, method]) => (
                    <button
                      key={method}
                      disabled={busy}
                      onClick={() => safe(() => moneyAction(method))}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="muted">
                  Connect the fixed borrower. Repayment remains available during
                  pause and impairment.
                </p>
              </section>
              <section className="panel">
                <h2>Risk & custody</h2>
                <dl>
                  <dt>Health factor</dt>
                  <dd>
                    {state.health?.error
                      ? "Unavailable"
                      : state.health == null
                        ? "N/A — no debt"
                        : `${(Number(state.health) / 10000).toFixed(4)} ×`}
                  </dd>
                  <dt>Vault issuer authorization</dt>
                  <dd>
                    {custody.error
                      ? "Unavailable"
                      : !state.custody
                        ? "Loading…"
                        : custody.authorized
                          ? "Authorized"
                          : "Not authorized"}
                  </dd>
                  <dt>Position</dt>
                  <dd className={p.impaired ? "danger" : ""}>
                    {p.error
                      ? "Unavailable"
                      : !state.position
                        ? "Loading…"
                        : p.impaired
                          ? "IMPAIRED"
                          : "Active"}
                  </dd>
                  <dt>Impairment reason</dt>
                  <dd>{p.impairment_reason?.tag ?? "—"}</dd>
                  <dt>Impaired at</dt>
                  <dd>
                    {p.impaired_at
                      ? new Date(Number(p.impaired_at) * 1000).toISOString()
                      : "—"}
                  </dd>
                  <dt>Credit pause</dt>
                  <dd>{state.config?.paused ? "Paused" : "Unpaused"}</dd>
                </dl>
              </section>
            </div>
            <section className="panel">
              <h2>NAV observation</h2>
              <div className="metrics">
                {metric("Latest price · Mock USD", nav.latest?.price)}
                {metric("Accepted price · Mock USD", nav.accepted?.price)}
                <div className="metric">
                  <span>Published timestamp</span>
                  <strong className="small">
                    {nav.latest
                      ? new Date(
                          Number(nav.latest.timestamp) * 1000,
                        ).toISOString()
                      : "Unavailable"}
                  </strong>
                </div>
              </div>
              <pre>
                {nav.error
                  ? `Blocked: ${typeof nav.error === "object" ? nav.error.tag : (names[nav.error] ?? nav.error)}`
                  : state.nav
                    ? "Latest observation is accepted and valid."
                    : "Loading NAV status…"}
              </pre>
            </section>
          </>
        )}
        {screen === "Supplier payment" && (
          <section className="panel form">
            <p className="eyebrow">BORROWER → VAULT → APPROVED SUPPLIER</p>
            <h2>Pay a supplier with credit</h2>
            <p className="muted">
              The vault sends Mock USD directly to the approved supplier. An
              invoice ID provides replay protection; it does not verify an
              invoice.
            </p>
            <label>
              Supplier address
              <input
                value={supplier}
                onChange={(e) => setSupplier(e.target.value)}
              />
            </label>
            <label>
              Mock USD amount
              <input
                value={value}
                onChange={(e) => setValue(e.target.value)}
                inputMode="decimal"
              />
            </label>
            <label>
              Opaque invoice reference · 32-byte hex
              <input value={ref} onChange={(e) => setRef(e.target.value)} />
            </label>
            <div className="actions">
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  safe(() => {
                    if (!/^[a-fA-F0-9]{64}$/.test(ref))
                      throw new Error(
                        "Invoice reference must be 64 hex characters",
                      );
                    action("borrower", "credit", "draw_to_supplier", {
                      borrower: d.addresses.borrower,
                      supplier,
                      invoice_ref: Uint8Array.from(
                        ref.match(/../g)!.map((x) => parseInt(x, 16)),
                      ),
                      amount: amount(value),
                    });
                  })
                }
              >
                Pay supplier ↗
              </button>
              <button disabled={busy} onClick={() => setRef(randomRef())}>
                New random reference
              </button>
            </div>
          </section>
        )}
        {screen === "Liquidation" && (
          <section className="panel form">
            <h2>Permission-aware liquidation</h2>
            <p className="muted">
              Both protocol approval and issuer authorization are required.
              Healthy or impaired positions cannot be liquidated.
            </p>
            <div className="metrics">
              {metric("Debt · Mock USD", p.debt_amount)}
              {metric("Collateral · RWA", p.collateral_amount)}
            </div>
            <label>
              Intended liquidator
              <select value={liq} onChange={(e) => setLiq(e.target.value)}>
                <option value="liquidator">Approved liquidator</option>
                <option value="outsider">
                  Unauthorized demonstration account
                </option>
              </select>
            </label>
            <code className="address">{d.addresses[liq]}</code>
            <dl>
              <dt>Protocol approval</dt>
              <dd>{state.liquidator?.protocol_approved ? "Yes" : "No"}</dd>
              <dt>Issuer authorization</dt>
              <dd>{state.liquidator?.issuer_authorized ? "Yes" : "No"}</dd>
            </dl>
            <label>
              Debt to repay · Mock USD
              <input value={value} onChange={(e) => setValue(e.target.value)} />
            </label>
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                safe(() =>
                  action(liq, "credit", "liquidate", {
                    liquidator: d.addresses[liq],
                    borrower: d.addresses.borrower,
                    debt_amount: amount(value),
                  }),
                )
              }
            >
              Liquidate ↗
            </button>
            <p className="muted">
              Selecting an account does not switch Freighter. Connect the
              matching signer.
            </p>
          </section>
        )}
        {screen === "Issuer / admin" && (
          <div className="two">
            <section className="panel">
              <h2>Issuer controls</h2>
              <p className="muted">
                Requires the Mock RWA issuer wallet. Target the vault to freeze
                deposited collateral.
              </p>
              <label>
                Collateral holder address
                <input
                  value={adminTarget}
                  onChange={(e) => setAdminTarget(e.target.value)}
                />
              </label>
              <div className="actions">
                <button
                  disabled={busy}
                  onClick={() => issuerAuth(adminTarget, true)}
                >
                  Authorize holder
                </button>
                <button
                  disabled={busy}
                  onClick={() => issuerAuth(adminTarget, false)}
                >
                  Revoke / freeze holder
                </button>
              </div>
              <div className="actions">
                <button
                  disabled={busy}
                  onClick={() => setAdminTarget(d.contracts.credit)}
                >
                  Target vault
                </button>
                <button
                  disabled={busy}
                  onClick={() => setAdminTarget(d.addresses.liquidator)}
                >
                  Target liquidator
                </button>
              </div>
              <label>
                Clawback amount · RWA
                <input value={claw} onChange={(e) => setClaw(e.target.value)} />
              </label>
              <button
                className="destructive"
                disabled={busy}
                onClick={() =>
                  safe(() =>
                    action("rwaIssuer", "collateral", "clawback", {}, [
                      S.nativeToScVal(adminTarget, { type: "address" }),
                      S.nativeToScVal(amount(claw), { type: "i128" }),
                    ]),
                  )
                }
              >
                Claw back collateral
              </button>
            </section>
            <section className="panel">
              <h2>Protocol controls</h2>
              <p className="muted">Requires the protocol admin wallet.</p>
              <div className="actions">
                <button
                  disabled={busy}
                  onClick={() =>
                    action("admin", "credit", "set_paused", { paused: true })
                  }
                >
                  Pause credit
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    action("admin", "credit", "set_paused", { paused: false })
                  }
                >
                  Unpause credit
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    action("admin", "credit", "mark_impaired", {
                      reason: { tag: "AdminDecision" },
                    })
                  }
                >
                  Mark impaired
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    action("admin", "credit", "reconcile_collateral")
                  }
                >
                  Reconcile loss
                </button>
              </div>
              <h3>Liquidator protocol approval</h3>
              <div className="actions">
                <button
                  disabled={busy}
                  onClick={() =>
                    action("admin", "credit", "set_authorized_liquidator", {
                      liquidator: d.addresses.outsider,
                      approved: true,
                    })
                  }
                >
                  Approve demo outsider
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    action("admin", "credit", "set_authorized_liquidator", {
                      liquidator: d.addresses.outsider,
                      approved: false,
                    })
                  }
                >
                  Revoke demo outsider
                </button>
              </div>
              <h3>Mock oracle</h3>
              <div className="actions">
                {[
                  ["Normal NAV", 10_000_000n, 0],
                  ["Liquidation NAV", 8_500_000n, 0],
                  ["Stale NAV", 10_000_000n, -4000],
                  ["Abnormal NAV", 13_000_000n, 0],
                ].map(([label, price, offset]) => (
                  <button
                    key={String(label)}
                    disabled={busy}
                    onClick={() =>
                      action("admin", "oracle", "publish", {
                        price,
                        timestamp: BigInt(
                          Math.floor(Date.now() / 1000) - 10 + Number(offset),
                        ),
                      })
                    }
                  >
                    {String(label)}
                  </button>
                ))}
                <button
                  disabled={busy}
                  onClick={() => action("admin", "credit", "accept_nav")}
                >
                  Accept latest NAV
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    action("admin", "oracle", "set_paused", { paused: true })
                  }
                >
                  Pause oracle
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    action("admin", "oracle", "set_paused", { paused: false })
                  }
                >
                  Unpause oracle
                </button>
              </div>
              <p className="muted">
                Publish and accept a fresh NAV separately. Impairment cannot be
                cleared in this MVP.
              </p>
            </section>
          </div>
        )}
        <section className="result" aria-live="polite">
          <b>{busy ? "IN PROGRESS" : "TRANSACTION / RPC RESULT"}</b>
          <pre>
            {result ||
              "Connect Freighter to execute a signed testnet transaction."}
          </pre>
          {hash && (
            <a
              target="_blank"
              rel="noreferrer"
              href={`https://stellar.expert/explorer/testnet/tx/${hash}`}
            >
              {hash} ↗
            </a>
          )}
        </section>
        <footer>
          PermissionedRWA Credit · One borrower per vault · Issuer-controlled
          collateral · No issuer redemption integration
        </footer>
      </main>
    </div>
  );
}
function randomRef() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
