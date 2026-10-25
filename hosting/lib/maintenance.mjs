import { S, rpcFor, snapshot, prepareService, plain } from "./chain.mjs";
const id = () => crypto.randomUUID();
export async function maintenance(env, m, store) {
  const owner = id();
  if (!(await store.lease(owner))) return { status: "busy" };
  try {
    const rpc = await rpcFor(m);
    // Persist intent and envelope BEFORE send. Unknown submissions are never replaced blindly.
    async function settle(name, create) {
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
      if (pending.submitted) return "pending";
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
    const cursor = await store.get("cursor", "issuer");
    const query = {
      filters: [{ type: "contract", contractIds: [m.contracts.collateral] }],
      limit: 100,
    };
    if (cursor?.cursor) query.cursor = cursor.cursor;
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
    if (result.events.length)
      await store.put("cursor", "issuer", {
        cursor: result.events.at(-1).pagingToken ?? result.events.at(-1).id,
        ledger: result.latestLedger,
      });
    if (
      !observed.pinsMatch ||
      !observed.agentMatches ||
      !observed.poolAuthorized ||
      !observed.controllerAuthorized
    ) {
      const reason = !observed.pinsMatch
        ? "DEPENDENCY_CHANGED"
        : !observed.agentMatches
          ? "AGENT_CHANGED"
          : "CUSTODY_UNAUTHORIZED";
      if (!(await store.get("incident", reason)))
        await store.put("incident", reason, {
          id: reason,
          status: "OPEN",
          kind: reason,
          hash: null,
          before: previous?.snapshot ?? null,
          after: observed,
          lossAttribution: "UNDETERMINED",
        });
    }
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
      guardian = await settle("suspend", () =>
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
      oracle = await settle("oracle", async () => {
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
        return prepareService(
          m,
          key,
          "oracle",
          "set_prices",
          {
            prices: new Map(pairs.map((a) => [a, 10000000n])),
            timestamp: BigInt(ledger.closeTime),
          },
          rpc,
        );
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
