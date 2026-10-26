import { S, rpcFor, snapshot, prepareService, plain } from "./chain.mjs";
import { redstonePrices, REDSTONE } from "./redstone.mjs";
const id = () => crypto.randomUUID();
const maxTime = (m, envelope) => {
  let t = S.TransactionBuilder.fromXDR(envelope, m.networkPassphrase);
  if (t.innerTransaction) t = t.innerTransaction;
  return BigInt(t.timeBounds?.maxTime ?? 0);
};
// Persist intent and envelope BEFORE send. Unknown submissions are never replaced blindly.
export async function settle(store, rpc, m, name, create) {
  let pending = await store.get("service", name);
  if (!pending) {
    pending = {
      ...(await create()),
      createdAt: Date.now(),
      submitted: false,
    };
    await store.put("service", name, pending);
  }
  const found = await rpc.getTransaction(pending.hash);
  if (found.status === "SUCCESS") {
    await store.put("serviceReceipt", pending.hash, {
      name,
      hash: pending.hash,
      ledger: found.ledger,
      status: "confirmed",
      ...(pending.source ? { source: pending.source } : {}),
    });
    await store.remove("service", name);
    return "confirmed";
  }
  if (found.status === "FAILED") {
    await store.put("serviceReceipt", pending.hash, {
      name,
      hash: pending.hash,
      status: "failed",
    });
    await store.remove("service", name);
    throw Error("Service transaction failed");
  }
  if (pending.submitted) {
    // Unseen once a closed ledger is past its time bound, the envelope can never be included.
    const bound = maxTime(m, pending.envelope);
    if (!bound || BigInt(found.latestLedgerCloseTime ?? 0) <= bound)
      return "pending";
    await store.put("serviceReceipt", pending.hash, {
      name,
      hash: pending.hash,
      status: "expired",
    });
    await store.remove("service", name);
    return settle(store, rpc, m, name, create);
  }
  // Record before network IO. An outage after this point requires hash recheck.
  pending.submitted = true;
  await store.put("service", name, pending);
  const sent = await rpc.sendTransaction(
    S.TransactionBuilder.fromXDR(pending.envelope, m.networkPassphrase),
  );
  if (sent.status === "ERROR")
    throw Error("Service submission rejected; inspect persisted hash");
  return "pending";
}
// Event cursors are TOID paging tokens; the ledger is the high 32 bits.
const cursorLedger = (cursor) =>
  Number(BigInt(String(cursor).split("-")[0]) >> 32n);
export async function scanIssuerEvents(m, store, rpc, previous, observed) {
  const cursor = await store.get("cursor", "issuer");
  const query = {
    filters: [{ type: "contract", contractIds: [m.contracts.collateral] }],
    limit: 100,
  };
  const from = cursor?.cursor
    ? cursorLedger(cursor.cursor)
    : m.monitorStartLedger;
  const { oldestLedger } = await rpc.getHealth();
  if (from < oldestLedger) {
    // Events older than RPC retention are gone, so an unseen clawback cannot be ruled out.
    const gap = `MONITORING_GAP:${from}`;
    if (!(await store.get("incident", gap))) {
      await store.put("incident", gap, {
        id: gap,
        status: "OPEN",
        kind: "MONITORING_GAP",
        hash: null,
        fromLedger: from,
        toLedger: oldestLedger,
        before: previous?.snapshot ?? null,
        after: observed,
        lossAttribution: "UNDETERMINED",
        openedAt: new Date().toISOString(),
      });
      await store.audit("chain", "incident_observed", gap);
    }
    // Margin (~1 minute) so retention trimming before the query cannot reject it.
    query.startLedger = oldestLedger + 12;
  } else if (cursor?.cursor) query.cursor = cursor.cursor;
  else query.startLedger = m.monitorStartLedger;
  const result = await rpc.getEvents(query);
  for (const ev of result.events) {
    const topics = ev.topic.map((v) => S.scValToNative(v));
    const data = S.scValToNative(ev.value);
    const tag = String(topics[0]);
    const holder =
      [...topics, data].some((x) => x === m.contracts.pool) ||
      JSON.stringify(plain(data)).includes(m.contracts.pool);
    const relevant =
      holder &&
      (tag === "clawback" || (tag === "set_authorized" && data === false));
    if (!relevant) continue;
    if (!ev.txHash)
      throw Error("Issuer event transaction identity unavailable");
    const tx = await rpc.getTransaction(ev.txHash);
    if (tx.status !== "SUCCESS")
      throw Error("Issuer transaction confirmation unavailable");
    const incidentId = `${ev.txHash}:${ev.id}`;
    if (!(await store.get("incident", incidentId))) {
      await store.put("incident", incidentId, {
        id: incidentId,
        status: "OPEN",
        kind: tag === "clawback" ? "CLAWBACK" : "POOL_FREEZE",
        hash: ev.txHash,
        ledger: ev.ledger,
        asset: m.contracts.collateral,
        holder: m.contracts.pool,
        amount: tag === "clawback" ? String(data) : null,
        before: previous?.snapshot ?? null,
        after: observed,
        lossAttribution: "UNDETERMINED",
        openedAt: new Date().toISOString(),
      });
      await store.audit("chain", "incident_observed", incidentId);
    }
  }
  // Advance only after the full fetched page has been durably processed. Preserve cursor on errors.
  // The response cursor also passes empty ranges: RPC scans at most 10,000 ledgers per request.
  const next =
    result.cursor ||
    result.events.at(-1)?.pagingToken ||
    result.events.at(-1)?.id;
  if (next)
    await store.put("cursor", "issuer", {
      cursor: next,
      ledger: result.latestLedger,
    });
}
export async function recordConditionIncident(
  store,
  reason,
  previous,
  observed,
) {
  const incidents = await store.all("incident");
  // Only an open record masks the condition; a resolved one must not hide a recurrence.
  if (incidents.some((i) => i.kind === reason && i.status !== "RESOLVED"))
    return;
  const incidentId = `${reason}:${observed.at}`;
  await store.put("incident", incidentId, {
    id: incidentId,
    status: "OPEN",
    kind: reason,
    hash: null,
    before: previous?.snapshot ?? null,
    after: observed,
    lossAttribution: "UNDETERMINED",
  });
  await store.audit("chain", "incident_observed", incidentId);
}
export async function maintenance(env, m, store) {
  const owner = id();
  if (!(await store.lease(owner))) return { status: "busy" };
  try {
    const rpc = await rpcFor(m);
    let observed;
    try {
      observed = await snapshot(m, rpc);
    } catch (error) {
      await store.put("monitor", "latest", {
        ...(await store.get("monitor", "latest")),
        available: false,
        error: "Chain reads unavailable; no healthy inference",
        failedAt: new Date().toISOString(),
      });
      throw error;
    }
    const previous = await store.get("monitor", "latest");
    await scanIssuerEvents(m, store, rpc, previous, observed);
    if (
      !observed.pinsMatch ||
      !observed.agentMatches ||
      !observed.poolAuthorized ||
      !observed.controllerAuthorized
    )
      await recordConditionIncident(
        store,
        !observed.pinsMatch
          ? "DEPENDENCY_CHANGED"
          : !observed.agentMatches
            ? "AGENT_CHANGED"
            : "CUSTODY_UNAUTHORIZED",
        previous,
        observed,
      );
    const open = (await store.all("incident")).filter(
      (i) => i.status !== "RESOLVED",
    );
    let guardian = "not_needed";
    const existingSuspend = await store.get("service", "suspend");
    if ((open.length && observed.admission.active) || existingSuspend) {
      if (!env.DEMO_GUARDIAN_SEED)
        throw Error("Guardian unavailable; suspension unconfirmed");
      const key = S.Keypair.fromSecret(env.DEMO_GUARDIAN_SEED);
      if (key.publicKey() !== m.guardian)
        throw Error("Guardian identity mismatch");
      guardian = await settle(store, rpc, m, "suspend", () =>
        prepareService(
          m,
          key,
          "treasury",
          "suspend_route",
          {
            actor: m.guardian,
            reason_ref: S.hash(
              Buffer.from(
                open
                  .map((x) => x.id)
                  .sort()
                  .join("|"),
              ),
            ),
          },
          rpc,
        ),
      );
    }
    const last = await store.get("oracleRefresh", "latest");
    let oracle = "not_due";
    if (
      env.DEMO_ORACLE_SEED &&
      (!last ||
        Date.now() - last.at > 15 * 60 * 1000 ||
        (await store.get("service", "oracle")))
    ) {
      const key = S.Keypair.fromSecret(env.DEMO_ORACLE_SEED);
      if (key.publicKey() !== m.oraclePublisher)
        throw Error("Oracle publisher mismatch");
      oracle = await settle(store, rpc, m, "oracle", async () => {
        const ledger = await rpc.getLatestLedger();
        const pairs = [
          m.contracts.collateral,
          m.contracts.usd,
          m.contracts.usdt,
        ].sort((a, b) =>
          Buffer.compare(
            S.nativeToScVal(a, { type: "address" }).toXDR(),
            S.nativeToScVal(b, { type: "address" }).toXDR(),
          ),
        );
        const mirrored = m.oraclePricing?.mode === REDSTONE.mode ? await redstonePrices(m) : null;
        if (m.oraclePricing && !mirrored) throw Error('Unsupported oracle pricing mode');
        const prepared = await prepareService(
          m,
          key,
          "oracle",
          "set_prices",
          {
            prices: mirrored?.prices ?? new Map(pairs.map((a) => [a, 10000000n])),
            timestamp: mirrored?.timestamp ?? BigInt(ledger.closeTime),
          },
          rpc,
        );
        return { ...prepared, ...(mirrored ? { source:mirrored.evidence } : {}) };
      });
      if (oracle === "confirmed")
        await store.put("oracleRefresh", "latest", { at: Date.now() });
    }
    observed = await snapshot(m, rpc);
    await store.put("monitor", "latest", {
      available: true,
      snapshot: observed,
      openIncidents: open.length,
      guardian,
      oracle,
      lastSuccess: new Date().toISOString(),
    });
    return {
      status: "ok",
      openIncidents: open.length,
      guardian,
      oracle,
      admission: observed.admission,
    };
  } catch (error) {
    await store.put("monitor", "latest", {
      ...(await store.get("monitor", "latest")),
      available: false,
      failedAt: new Date().toISOString(),
      error: String(error.message),
    });
    await store.put("maintenance", "failure", {
      at: new Date().toISOString(),
      error: String(error.message),
    });
    return { status: "unavailable", error: String(error.message) };
  } finally {
    await store.release(owner);
  }
}
