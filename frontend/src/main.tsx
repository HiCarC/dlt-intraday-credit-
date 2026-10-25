import { collateralQuote, availableCredit } from "../../lib/credit-view.mjs";
import React, { useEffect, useState, useRef } from "react";
import { createRoot } from "react-dom/client";
import * as S from "@stellar/stellar-sdk";
import {
  connect,
  ledgerTimestamp,
  readScenarioResults,
  debtLiquidity,
  transactionStatus,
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
import {
  validateDeployment,
  explorerUrl,
  assertRpcNetwork,
} from "../../lib/network-config.mjs";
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
  const refreshing = useRef(false);
  const [lastRefresh, setLastRefresh] = useState("");
  const [pending, setPending] = useState(false);
  const [d, setD] = useState<Deployment>();
  const [scenarioResults, setScenarioResults] = useState<any[]>([]);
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
  const [minOut, setMinOut] = useState("60");
  useEffect(() => {
    fetch(
      new URLSearchParams(location.search).get("fixture") === "freighter-final2"
        ? "/freighter-final2.json"
        : new URLSearchParams(location.search).get("network") === "mainnet"
          ? "/deployment-mainnet.json"
          : "/deployment.json",
    )
      .then((r) => {
        if (
          !r.ok ||
          !r.headers.get("content-type")?.includes("application/json")
        )
          throw new Error(
            "Deployment unavailable. Publish a verified manifest for the requested network; testnet is the default.",
          );
        return r.json();
      })
      .then(async (x) => {
        validateDeployment(x);
        const requestedNetwork = new URLSearchParams(location.search).get(
          "network",
        );
        if (requestedNetwork && requestedNetwork !== x.network)
          throw new Error("Requested network differs from deployment");
        await assertRpcNetwork(new S.rpc.Server(x.rpcUrl), x);
        setD(x);
        const savedHash = sessionStorage.getItem(
          `pending-tx:${x.network}:${x.contracts.credit}`,
        );
        if (savedHash && /^[a-f0-9]{64}$/.test(savedHash)) {
          setHash(savedHash);
          setPending(true);
          setResult(
            "Confirmation pending / unknown. Recheck the saved transaction before submitting another.",
          );
        }
        setSupplier(x.addresses.supplier);
        setAdminTarget(x.contracts.credit);
        setRef(randomRef());
      })
      .catch((e) => setLoadError(e.message));
  }, []);
  async function refresh() {
    if (!d || refreshing.current) return;
    refreshing.current = true;
    try {
      const entries = await Promise.all(
        [
          ["supplier", "supplier_approved", { supplier }],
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
      let liquidity: unknown;
      try {
        liquidity = await debtLiquidity(d);
      } catch (e) {
        liquidity = { error: decode(e) };
      }
      setState({ ...Object.fromEntries(entries), liquidity });
      const results = await readScenarioResults(d);
      setScenarioResults(results);
      if (
        entries.every(
          ([, v]) =>
            !(v && typeof v === "object" && "error" in v && v.error != null),
        ) &&
        typeof liquidity === "bigint" &&
        results.every((r) => !r.error && !r.custody?.error)
      )
        setLastRefresh(new Date().toISOString());
    } finally {
      refreshing.current = false;
    }
  }
  useEffect(() => {
    refresh().catch((e) => setResult(decode(e)));
    const timer = setInterval(() => {
      if (document.visibilityState === "visible")
        refresh().catch((e) => setResult(decode(e)));
    }, 15000);
    return () => clearInterval(timer);
  }, [d, liq, supplier]);
  async function work(fn: () => Promise<unknown>) {
    setBusy(true);
    if (!pending) setHash("");
    setResult("Waiting for wallet / network…");
    try {
      const r: any = await fn();
      if (r?.hash) {
        setHash(r.hash);
        setPending(r.stage === "pending");
        if (d && r.stage !== "pending")
          sessionStorage.removeItem(
            `pending-tx:${d.network}:${d.contracts.credit}`,
          );
        setResult(
          r.stage === "confirmed"
            ? `Confirmed on Stellar ${d?.network === "mainnet" ? "Mainnet" : "Testnet"}.`
            : r.stage === "failed"
              ? "Submitted transaction failed."
              : "Confirmation pending / unknown. Recheck status before submitting another transaction.",
        );
        await refresh();
      } else setResult(typeof r === "string" ? r : pretty(r));
    } catch (e) {
      setResult(
        pending ? `Confirmation pending / unknown: ${decode(e)}` : decode(e),
      );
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
    if (!d || pending) return;
    await work(() =>
      transact(
        d,
        wallet,
        d.addresses[role],
        kind,
        method,
        args,
        raw,
        (hash) => {
          setHash(hash);
          sessionStorage.setItem(
            `pending-tx:${d.network}:${d.contracts.credit}`,
            hash,
          );
          setPending(true);
          setResult("Submitted. Waiting for confirmation…");
        },
      ),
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
    const issue =
      v && typeof v === "object" && "error" in v
        ? String(v.error).split("\n")[0]
        : undefined;
    return (
      <div className="metric">
        <span>{label}</span>
        <strong>
          {v == null || typeof v === "object" ? "Unavailable" : format(v)}
        </strong>
        {issue && <small className="danger">{issue}</small>}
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
        <p>{loadError || "Loading deployment configuration…"}</p>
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
          <span className="dot" /> Stellar {d.network}
          <br />
          <small>Mock assets. Real authorization checks.</small>
        </div>
      </aside>
      <main>
        <header>
          <div>
            <p className="eyebrow">HACKMERIDIAN · ARCHITECTURE DEMO</p>
            <h1>{screen}</h1>
            <a href="/submission.html">
              Architecture, evidence and walkthrough →
            </a>
          </div>
          <button
            disabled={busy || pending}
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
          <b>
            {d.network === "mainnet"
              ? "MAINNET · EXPERIMENTAL MOCK-ASSET DEMO"
              : "TESTNET ONLY"}
          </b>{" "}
          Mock RWA + Mock USD. No real issuer integration, approval, or
          guaranteed liquidation liquidity.
        </div>
        <section className="identity">
          <span>
            Fixed borrower <code>{short(d.addresses.borrower)}</code>
          </span>
          <span>
            Vault{" "}
            <a
              href={explorerUrl(d, "contract", d.contracts.credit)}
              target="_blank"
              rel="noreferrer"
            >
              {short(d.contracts.credit)} ↗
            </a>
          </span>
          <button
            className="text"
            disabled={busy || pending}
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
              {metric("LTV headroom · Mock USD", state.available)}
              {metric("Vault liquidity · Mock USD", state.liquidity)}
              {metric("Available credit · Mock USD", availableCredit(state))}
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
                      disabled={busy || pending}
                      onClick={() => safe(() => moneyAction(method))}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="muted">
                  Connect the fixed borrower. Repayment remains available during
                  pause and impairment. Recorded impairment is permanent; no
                  recovery release exists.
                </p>
              </section>
              <section className="panel">
                <h2>Risk & custody</h2>
                <dl>
                  <dt>Health factor</dt>
                  <dd>
                    {state.health === null
                      ? "N/A — no debt"
                      : typeof state.health === "bigint"
                        ? `${(Number(state.health) / 10000).toFixed(4)} ×`
                        : "Unavailable"}
                  </dd>
                  <dt>Vault issuer authorization</dt>
                  <dd>
                    {!state.custody
                      ? "Loading…"
                      : typeof custody.authorized !== "boolean"
                        ? "Unavailable"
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
                  <dt>Custody shortfall · RWA</dt>
                  <dd>
                    {typeof custody.shortfall === "bigint"
                      ? format(custody.shortfall)
                      : "Unavailable"}
                  </dd>
                  <dt>Oracle usability</dt>
                  <dd>
                    {!state.nav
                      ? "Loading…"
                      : state.nav.error
                        ? `Blocked: ${names[state.nav.error] ?? "Unavailable"}`
                        : "Usable"}
                  </dd>
                  <dt>Credit pause</dt>
                  <dd>
                    {!state.config || state.config.error
                      ? "Unavailable"
                      : state.config.paused
                        ? "Paused"
                        : "Unpaused"}
                  </dd>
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
            <section className="panel">
              <h2>Liquidation and issuer-incident results</h2>
              <p className="muted">
                Read-only states from separate scenario vaults on this network,
                refreshed from RPC. These are independent of the connected
                borrower's vault.
              </p>
              {d.network === "mainnet" && (
                <p>
                  No mainnet incident scenarios have been published.{" "}
                  <a href="/submission.html">View recorded testnet evidence</a>.
                </p>
              )}
              {scenarioResults.map((r) => (
                <div key={r.scenario}>
                  <h3>
                    {r.scenario === "payments"
                      ? "Supplier payment / liquidation"
                      : r.scenario}
                  </h3>
                  {r.contract && (
                    <a
                      href={explorerUrl(d, "contract", r.contract)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {short(r.contract)} ↗
                    </a>
                  )}
                  {r.error ? (
                    <p>Unavailable: {r.error}</p>
                  ) : (
                    <>
                      <div className="metrics">
                        {metric(
                          "Recorded collateral · RWA",
                          r.position?.collateral_amount,
                        )}
                        {metric("Actual custody · RWA", r.custody?.actual)}
                        {metric("Debt · Mock USD", r.position?.debt_amount)}
                        {metric(
                          "Cumulative loss · RWA",
                          r.position?.collateral_loss_amount,
                        )}
                      </div>
                      <p>
                        Stored impairment:{" "}
                        {typeof r.position?.impaired === "boolean"
                          ? String(r.position.impaired)
                          : "Unavailable"}
                        . Live custody:{" "}
                        {r.custody?.issue != null
                          ? (names[r.custody.issue] ?? "Unavailable")
                          : "Covered and authorized"}
                        .
                      </p>
                    </>
                  )}
                </div>
              ))}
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
                disabled={
                  busy ||
                  pending ||
                  !state.config ||
                  !!state.config.error ||
                  state.config.paused ||
                  !state.position ||
                  !!state.position.error ||
                  state.position.impaired ||
                  !state.custody ||
                  !!state.custody.error ||
                  state.custody.issue != null ||
                  !state.nav ||
                  state.nav.error != null ||
                  state.supplier !== true
                }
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
              <button
                disabled={busy || pending}
                onClick={() => setRef(randomRef())}
              >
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
              <div>
                Health factor:{" "}
                {typeof state.health === "bigint"
                  ? `${(Number(state.health) / 10000).toFixed(4)} ×`
                  : state.health === null
                    ? "N/A — no debt"
                    : "Unavailable"}
              </div>
              <div>
                Liquidation: {liquidationEligibility(state, nav, value)}
              </div>
              {metric(
                "Indicative collateral payout · RWA",
                liquidationQuote(value, nav.accepted, state.config?.risk),
              )}
            </div>
            <label>
              Intended liquidator
              <select value={liq} onChange={(e) => setLiq(e.target.value)}>
                <option value="liquidator">Approved liquidator</option>
                {d.addresses.outsider && (
                  <option value="outsider">
                    Demo outsider (check approvals below)
                  </option>
                )}
              </select>
            </label>
            <code className="address">{d.addresses[liq]}</code>
            <dl>
              <dt>Protocol approval</dt>
              <dd>
                {typeof state.liquidator?.protocol_approved !== "boolean"
                  ? "Unavailable"
                  : state.liquidator.protocol_approved
                    ? "Yes"
                    : "No"}
              </dd>
              <dt>Issuer authorization</dt>
              <dd>
                {typeof state.liquidator?.issuer_authorized !== "boolean"
                  ? "Unavailable"
                  : state.liquidator.issuer_authorized
                    ? "Yes"
                    : "No"}
              </dd>
            </dl>
            <label>
              Debt to repay · Mock USD
              <input value={value} onChange={(e) => setValue(e.target.value)} />
            </label>
            <label>
              Minimum collateral out
              <input
                value={minOut}
                onChange={(e) => setMinOut(e.target.value)}
                inputMode="decimal"
              />
            </label>
            <button
              className="primary"
              disabled={busy || pending}
              onClick={() =>
                safe(() =>
                  action(liq, "credit", "liquidate", {
                    liquidator: d.addresses[liq],
                    borrower: d.addresses.borrower,
                    debt_amount: amount(value),
                    min_collateral_out: amount(minOut),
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
                  disabled={busy || pending}
                  onClick={() => issuerAuth(adminTarget, true)}
                >
                  Authorize holder
                </button>
                <button
                  disabled={busy || pending}
                  onClick={() => issuerAuth(adminTarget, false)}
                >
                  Revoke / freeze holder
                </button>
              </div>
              <div className="actions">
                <button
                  disabled={busy || pending}
                  onClick={() => setAdminTarget(d.contracts.credit)}
                >
                  Target vault
                </button>
                <button
                  disabled={busy || pending}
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
                disabled={busy || pending}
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
                  disabled={busy || pending}
                  onClick={() =>
                    action("admin", "credit", "set_paused", { paused: true })
                  }
                >
                  Pause credit
                </button>
                <button
                  disabled={busy || pending}
                  onClick={() =>
                    action("admin", "credit", "set_paused", { paused: false })
                  }
                >
                  Unpause credit
                </button>
                <button
                  disabled={busy || pending}
                  onClick={() =>
                    action("admin", "credit", "mark_impaired", {
                      reason: { tag: "AdminDecision" },
                    })
                  }
                >
                  Mark impaired (admin decision)
                </button>
                <button
                  disabled={busy || pending}
                  onClick={() =>
                    action("admin", "credit", "reconcile_collateral")
                  }
                >
                  Reconcile custody / record incident
                </button>
              </div>
              <button
                disabled={busy || pending}
                onClick={() =>
                  action("admin", "credit", "set_supplier", {
                    supplier: d.addresses.supplier,
                    approved: true,
                  })
                }
              >
                Approve configured supplier
              </button>
              <h3>Liquidator protocol approval</h3>
              <div className="actions">
                <button
                  disabled={busy || pending}
                  onClick={() =>
                    action("admin", "credit", "set_authorized_liquidator", {
                      liquidator:
                        d.addresses.outsider ?? d.addresses.liquidator,
                      approved: true,
                    })
                  }
                >
                  Approve{" "}
                  {d.addresses.outsider
                    ? "demo outsider"
                    : "configured liquidator"}
                </button>
                <button
                  disabled={busy || pending}
                  onClick={() =>
                    action("admin", "credit", "set_authorized_liquidator", {
                      liquidator:
                        d.addresses.outsider ?? d.addresses.liquidator,
                      approved: false,
                    })
                  }
                >
                  Revoke{" "}
                  {d.addresses.outsider
                    ? "demo outsider"
                    : "configured liquidator"}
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
                    disabled={busy || pending}
                    onClick={async () =>
                      action("admin", "oracle", "publish", {
                        price,
                        timestamp:
                          (await ledgerTimestamp(d)) + BigInt(Number(offset)),
                      })
                    }
                  >
                    {String(label)}
                  </button>
                ))}
                <button
                  disabled={busy || pending}
                  onClick={() => action("admin", "credit", "accept_nav")}
                >
                  Accept latest NAV
                </button>
                <button
                  disabled={busy || pending}
                  onClick={() =>
                    action("admin", "oracle", "set_paused", { paused: true })
                  }
                >
                  Pause oracle
                </button>
                <button
                  disabled={busy || pending}
                  onClick={() =>
                    action("admin", "oracle", "set_paused", { paused: false })
                  }
                >
                  Unpause oracle
                </button>
              </div>
              <p className="muted">
                Publish and accept a fresh NAV separately. Impairment cannot be
                cleared. After full repayment and restored permissions, admin
                cannot reopen credit or release impaired collateral. Use a fresh
                deployment for another scenario.
              </p>
            </section>
          </div>
        )}
        <p className="muted">
          Last fully successful refresh: {lastRefresh || "Not yet available"}.
          Refreshes every 15 seconds while visible.
        </p>
        <section className="result" aria-live="polite">
          <b>{busy ? "IN PROGRESS" : "TRANSACTION / RPC RESULT"}</b>
          <pre>
            {result ||
              `Connect Freighter to execute a signed ${d.network} transaction.`}
          </pre>
          {pending && (
            <button
              disabled={busy}
              onClick={() => work(() => transactionStatus(d, hash))}
            >
              Recheck transaction status
            </button>
          )}
          {hash && (
            <a
              target="_blank"
              rel="noreferrer"
              href={explorerUrl(d, "tx", hash)}
            >
              {hash} ↗
            </a>
          )}
        </section>
        <p className="muted">
          <strong>
            {d.network === "testnet"
              ? "PermissionedRWA Credit is a testnet demonstration."
              : "PermissionedRWA Credit is an experimental mainnet mock-asset demonstration."}{" "}
            It uses mock assets and a mock NAV oracle. It does not integrate
            BENJI, USTBL, Franklin Templeton, Spiko, or any real issuer. It does
            not claim issuer approval, real liquidity, production-grade
            liquidation, or regulatory compliance.
          </strong>
        </p>
        <footer>
          PermissionedRWA Credit · One borrower per vault · Issuer-controlled
          collateral · No issuer redemption integration
        </footer>
      </main>
    </div>
  );
}
function liquidationQuote(
  input: string,
  nav: any,
  risk: any,
): bigint | undefined {
  try {
    if (!nav || !risk || nav.price <= 0n) return;
    return collateralQuote(
      amount(input),
      BigInt(nav.price),
      Number(risk.liquidation_bonus_bps),
    );
  } catch {
    return;
  }
}
function liquidationEligibility(s: any, nav: any, input: string) {
  if (
    !s.position ||
    s.position.error ||
    !s.config ||
    s.config.error ||
    !s.custody ||
    s.custody.error ||
    !s.nav ||
    !s.liquidator ||
    s.liquidator.error
  )
    return "Unavailable";
  if (s.config.paused) return "Blocked: paused";
  if (s.position.impaired) return "Blocked: impaired";
  if (!s.custody.authorized || s.custody.shortfall > 0n)
    return "Blocked: custody";
  if (!s.liquidator.protocol_approved || !s.liquidator.issuer_authorized)
    return "Blocked: liquidator permissions";
  if (s.nav.error) return "Blocked: NAV";
  const p = s.position,
    n = nav.accepted;
  if (!n || typeof p.debt_amount !== "bigint") return "Unavailable";
  if (
    p.debt_amount <= 0n ||
    ((BigInt(p.collateral_amount) * BigInt(n.price)) / 10000000n) *
      BigInt(s.config.risk.liquidation_threshold_bps) >
      p.debt_amount * 10000n
  )
    return "Blocked: healthy or no debt";
  try {
    const d = amount(input),
      out = liquidationQuote(input, n, s.config.risk);
    if (d > p.debt_amount || out === undefined || out > p.collateral_amount)
      return "Blocked: amount";
  } catch {
    return "Blocked: amount";
  }
  return "Eligible by current reads; simulation and liquidator funds required";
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
