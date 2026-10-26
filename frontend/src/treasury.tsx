import * as S from "@stellar/stellar-sdk";
import React, { useEffect, useRef, useState } from "react";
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
import { amount, format, pretty, short } from "./display";
import "./style.css";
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
  const refreshing = useRef<Promise<void> | null>(null);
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
  async function run(fn: () => Promise<any>) {
    setBusy(true);
    setError("");
    try {
      await fn();
      await refresh(m, true);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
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
  return (
    <main style={{ maxWidth: 1200, margin: "auto", padding: 28 }}>
      <a href="/submission.html">Architecture, walkthrough and evidence →</a>
      <h1>Treasury Credit on Blend</h1>
      <p>One business controller · shared Blend custody · Stellar testnet</p>
      <p role="note">
        <strong>Production routes blocked.</strong> SIMRWA, SIMUSDC and SIMUSDT0
        are synthetic. The pool runs the official Blend V2 WASM; backstop data
        and lending capital are fixtures. {m?.oraclePricing?.mode === 'redstone-mainnet-mirror'
          ? 'Prices relay RedStone mainnet USTRY, USDC and USDT0 observations through a testnet publisher. SIMRWA tracks the USTRY reference; this does not provide token backing or direct RedStone verification on testnet.'
          : 'Prices are synthetic fixtures.'} No formally eligible
        security, real USDC/USDT0 route or issuer agreement is established.
      </p>
      {m?.oraclePricing?.mode === 'redstone-mainnet-mirror' && (
        <p aria-label="RedStone reference prices">
          <strong>RedStone reference prices: </strong>
          {([['collateral', 'USTRY'], ['usd', 'USDC'], ['usdt', 'USDT0']] as const).map(([key, symbol]) => {
            const row = view?.rows.find((r: any) => r.key === key);
            return <span key={key}>{symbol}: {row?.price
              ? `$${(Number(row.price.price) / 10 ** Number(view.oracleDecimals)).toFixed(7)}`
              : 'Unavailable'} · </span>;
          })}
          Relay observation: {view?.rows[0]?.price
            ? new Date(Number(view.rows[0].price.timestamp) * 1000).toISOString()
            : 'Unavailable'}.
        </p>
      )}
      <button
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
          })
        }
      >
        Connect Freighter
      </button>{" "}
      <code>{short(wallet)}</code>{" "}
      <button
        disabled={!can || !wallet}
        onClick={() =>
          run(async () => {
            if (m) {
              await login(m, wallet);
              setSession(await api("/session"));
            }
          })
        }
      >
        Sign in to private workflow
      </button>
      <p>
        Wallet role:{" "}
        {business ? "Business" : approver ? "Approver" : "Unassigned"} · API
        role: {session?.role ?? "Not signed in"}
      </p>
      {error && (
        <p role="alert" style={{ color: "#a22929" }}>
          {error}
        </p>
      )}
      {tx && (
        <p role="status">
          Transaction{" "}
          <a
            target="_blank"
            rel="noreferrer"
            href={`https://stellar.expert/explorer/testnet/tx/${tx.hash}`}
          >
            {tx.hash}
          </a>
          : <strong>{tx.stage}</strong>{" "}
          <button
            onClick={() =>
              run(async () => {
                if (m) record(await status(m, tx.hash));
              })
            }
          >
            Recheck status
          </button>
          {tx.stage === "pending" &&
            " Confirmation is unknown; do not resubmit."}
        </p>
      )}
      <section>
        <h2>Pool and collateral</h2>
        <button
          disabled={!can || !business}
          onClick={() =>
            run(async () => {
              if (m)
                record(
                  await trustSyntheticAssets(m, wallet, (h) =>
                    record({ hash: h, stage: "pending" }),
                  ),
                );
            })
          }
        >
          Add synthetic test asset trustlines
        </button>
        <p>
          Last successful refresh: {lastSuccess || "Unavailable"} ·{" "}
          {view
            ? "Live reads"
            : "Reads unavailable; borrowing estimates disabled"}
        </p>
        <p>
          Pool <code>{m?.contracts.pool}</code>
          <br />
          Controller <code>{m?.contracts.controller}</code>
        </p>
        <p>
          Application pause: {view ? String(view.config.paused) : "Unavailable"}{" "}
          · Pool status: {view?.pool.status ?? "Unavailable"} · Oracle usable
          under selected pool policy:{" "}
          {view ? String(view.oracleUsable) : "Unavailable"} · Health:{" "}
          {view?.oracleUsable
            ? view.health === null
              ? "No debt"
              : format(view.health)
            : "Unavailable"}
        </p>
        <p>
          Current issuer custody permissions — pool:{" "}
          {view ? String(view.custodyAuthorization[0]) : "Unavailable"},
          controller:{" "}
          {view ? String(view.custodyAuthorization[1]) : "Unavailable"},
          business receipt:{" "}
          {view ? String(view.custodyAuthorization[2]) : "Unavailable"}. Revoked
          custody blocks new app borrowing; business receipt revocation blocks
          withdrawals.
        </p>
        <p>
          Blend handles interest, custody health checks and external
          liquidation. Our application pause does not stop auctions. The pinned
          release accepts prices up to 24 hours old.
        </p>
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
              const r = view?.rows.find((r: any) => r.key === k);
              return (
                <tr key={k}>
                  <td>{m?.assets[k]?.label ?? k}</td>
                  <td>{r ? format(r.wallet) : "Unavailable"}</td>
                  <td>{r ? format(r.col) : "Unavailable"}</td>
                  <td>
                    {k === "collateral"
                      ? r?.indicativeWithdrawable !== null &&
                        r?.indicativeWithdrawable !== undefined
                        ? format(r.indicativeWithdrawable)
                        : "Unavailable"
                      : "Not collateral"}
                  </td>
                  <td>{r ? format(r.debt) : "Unavailable"}</td>
                  <td>{r ? format(r.cash) : "Unavailable"}</td>
                  <td>{r ? `${Number(r.apr) / 100000}%` : "Unavailable"}</td>
                  <td>
                    {k === "collateral"
                      ? "Not a debt route"
                      : r?.indicativeAvailable !== null &&
                          r?.indicativeAvailable !== undefined
                        ? format(r.indicativeAvailable)
                        : "Unavailable"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p>
          Credit estimates include pool cash, utilization limits and risk
          factors; rounding, auctions, minimum collateral and execution-time
          changes can reduce the executable amount. Simulation is authoritative.
          Committed collateral is encumbered and cannot be counted toward
          another pool or pledge. Withdrawable collateral includes the pool’s
          minimum effective collateral and health margin, pool cash and integer
          rounding. It is an estimate; simulate the exact requested withdrawal.
        </p>
        <p>
          Requested withdrawal simulation: {withdrawQuote ?? "Not requested"}
        </p>
        <button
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
            })
          }
        >
          Simulate requested withdrawal
        </button>
        <label>
          Collateral amount{" "}
          <input
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setWithdrawQuote(undefined);
            }}
          />
        </label>{" "}
        <button
          disabled={!can || !business}
          onClick={() => run(() => send("supply", { amount: amount(value) }))}
        >
          Supply to Blend
        </button>{" "}
        <button
          disabled={!can || !business}
          onClick={() => run(() => send("withdraw", { amount: amount(value) }))}
        >
          Withdraw through Blend health checks
        </button>
        <p>
          <select
            aria-label="Debt asset"
            value={debt}
            onChange={(e) => setDebt(e.target.value)}
          >
            <option value="usd">SIMUSDC</option>
            <option value="usdt">SIMUSDT0</option>
          </select>{" "}
          <button
            disabled={!can || !business}
            onClick={() =>
              run(() =>
                send("repay", {
                  asset: m!.contracts[debt],
                  max_amount: amount(value),
                  close: true,
                }),
              )
            }
          >
            Repay accrued debt (amount is debit limit)
          </button>
        </p>
      </section>
      <section>
        <h2>Route admission and issuer incidents</h2>
        <p>
          Technical testnet admission:{" "}
          <strong>
            {admission
              ? admission.active
                ? BigInt(admission.expires_at) >
                  BigInt(Math.floor(Date.now() / 1000))
                  ? "APPROVED_TESTNET"
                  : "EXPIRED"
                : "SUSPENDED / NOT APPROVED"
              : "Unavailable"}
          </strong>
          . This is not legal or institutional approval.
        </p>
        <p>
          Authorized token agent: <code>{m?.agent}</code>. Original issuer
          remains part of the asset identity. The agent has native token-admin
          powers.
        </p>
        <p>
          Unattended monitoring:{" "}
          {connector?.monitor?.available
            ? "Available"
            : "Unavailable / not yet run"}
          . Last success: {connector?.monitor?.lastSuccess ?? "Not yet run"}.
          Open incidents: {connector?.monitor?.openIncidents ?? "Unknown"}.
        </p>
        {connector?.maintenanceFailure && (
          <p role="note">
            Last monitoring failure: {connector.maintenanceFailure.at} —{" "}
            {connector.maintenanceFailure.error}
          </p>
        )}
        <button
          disabled={!can}
          onClick={() =>
            run(async () => {
              const response = await fetch("/api/treasury/maintenance/tick", {
                method: "POST",
              });
              const result = await response.json();
              if (!response.ok || result.status === "unavailable")
                throw Error(result.error ?? "Monitoring unavailable");
              return result;
            })
          }
        >
          Observe and maintain demo now
        </button>
        <label>
          Route evidence note{" "}
          <input
            value={routeEvidence}
            onChange={(e) => setRouteEvidence(e.target.value)}
          />
        </label>
        <button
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
            })
          }
        >
          Approve or renew testnet route
        </button>
        <button
          disabled={!can || !approver}
          onClick={() =>
            run(() =>
              send("suspend_route", {
                actor: wallet,
                reason_ref: S.hash(
                  new TextEncoder().encode("Manual route suspension"),
                ),
              }),
            )
          }
        >
          Suspend route
        </button>
        {incidents.map((i) => (
          <article key={i.id}>
            <h3>
              {i.kind} · {i.status}
            </h3>
            <p>
              Pool loss attribution: {i.lossAttribution}. Recording an incident
              does not forgive debt or repair Blend accounting.
            </p>
            {i.hash && (
              <a
                href={`https://stellar.expert/explorer/testnet/tx/${i.hash}`}
                target="_blank"
                rel="noreferrer"
              >
                Issuer transaction
              </a>
            )}
            <pre>{pretty(i)}</pre>
            {i.status !== "RESOLVED" && (
              <button
                disabled={!can || !approver || !session}
                onClick={() =>
                  run(() =>
                    api("/incidents/resolve", {
                      id: i.id,
                      note: routeEvidence,
                    }),
                  )
                }
              >
                Record incident resolution (does not reactivate)
              </button>
            )}
          </article>
        ))}
      </section>
      <section>
        <h2>Private suppliers and payments</h2>
        <label>
          Supplier wallet{" "}
          <input
            style={{ width: "80%" }}
            value={recipient}
            onChange={(e) => setRecipient(e.target.value)}
          />
        </label>
        <p>
          <label>
            Verification evidence (private){" "}
            <input
              value={supplierEvidence}
              onChange={(e) => setSupplierEvidence(e.target.value)}
            />
          </label>{" "}
          <button
            disabled={!can || !approver || !session}
            onClick={() =>
              run(() =>
                api("/suppliers", {
                  address: recipient,
                  evidence: supplierEvidence,
                  xeroContactId: contactId || null,
                }),
              )
            }
          >
            Attest supplier verification
          </button>
        </p>
        <p>
          {suppliers.length} supplier records. A wallet attestation does not
          automatically prove invoice delivery.
        </p>
        <label>
          Payment amount{" "}
          <input
            value={paymentAmount}
            onChange={(e) => setPaymentAmount(e.target.value)}
          />
        </label>{" "}
        <label>
          Invoice reference{" "}
          <input value={xeroId} onChange={(e) => setXeroId(e.target.value)} />
        </label>
        <button
          disabled={!can || !session}
          onClick={() =>
            run(() =>
              api("/payments", {
                recipient,
                amount: paymentAmount,
                asset: m!.contracts[debt],
                reference: xeroId,
              }),
            )
          }
        >
          Prepare exact payment
        </button>
        {payments.map((p) => (
          <article
            key={p.id}
            style={{ border: "1px solid #cad2cb", padding: 16, marginTop: 12 }}
          >
            <strong>{p.source}</strong>
            <p>
              {p.status} · Invoice reference <code>{p.id}</code>
            </p>
            <pre>{pretty(p.payment)}</pre>
            {p.history
              ?.filter((h: any) => h.hash)
              .slice(-1)
              .map((h: any) => (
                <button
                  key={h.hash}
                  disabled={!can || !session}
                  onClick={() =>
                    run(() =>
                      api("/payments/reconcile", {
                        invoice: p.id,
                        hash: h.hash,
                        action: h.action ?? "pay",
                      }),
                    )
                  }
                >
                  Reconcile submitted payment
                </button>
              ))}
            <button
              disabled={!can || !approver}
              onClick={() =>
                run(async () => {
                  await api("/payments/revalidate", { invoice: p.id });
                  const r = await send("approve_payment", {
                    payment: paymentArgs(p.payment),
                  });
                  await api("/payments/reconcile", {
                    invoice: p.id,
                    hash: r.hash,
                    action: "approve_payment",
                  });
                })
              }
            >
              Approve exact onchain payment
            </button>{" "}
            <button
              disabled={!can || !business}
              onClick={() =>
                run(async () => {
                  await api("/payments/revalidate", { invoice: p.id });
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
                })
              }
            >
              Borrow and pay supplier atomically
            </button>{" "}
            <button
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
                })
              }
            >
              Revoke onchain approval
            </button>
          </article>
        ))}
        <p>
          Approval expires after ten minutes. Accounting changes require
          explicit onchain revocation; opaque/manual references are unverified
          payables.
        </p>
      </section>
      <section>
        <h2>Monitoring and liquidation exposure</h2>
        <p>
          Liquidation eligibility:{" "}
          {view?.oracleUsable ? String(view.liquidatable) : "Unavailable"} ·
          Active auction:{" "}
          {view?.auction
            ? "Yes"
            : view?.auctionError
              ? "Read unavailable"
              : view
                ? "None"
                : "Unavailable"}
        </p>
        {view?.auction && <pre>{pretty(view.auction)}</pre>}
        {view?.auctionError && <p>{view.auctionError}</p>}
        <p>
          Backend monitoring: {monitor?.available ? "Available" : "Unavailable"}{" "}
          · Last success: {monitor?.lastSuccess ?? "Unavailable"} · Open
          incidents: {monitor?.openIncidents ?? "Unknown"}
        </p>
        <p>
          Auctions are externally created and filled on Blend. This controller
          cannot restrict pool-wide liquidators or override an auction. A
          liquidator may acquire pool positions before any withdrawal; issuer
          permission requirements remain an admission blocker.
        </p>
        <button
          disabled={!can || !approver}
          onClick={() =>
            run(() => send("set_paused", { paused: !view?.config.paused }))
          }
        >
          Toggle application borrowing pause
        </button>
        <details>
          <summary>
            Pool reserve factors, indices and oracle observations
          </summary>
          <pre>{view ? pretty(view) : "Unavailable"}</pre>
        </details>
      </section>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
