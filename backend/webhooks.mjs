import { createHmac, timingSafeEqual } from "node:crypto";
import { digest } from "./store.mjs";
export function acceptWebhook(store, raw, signature, key) {
  if (!key) throw new Error("Xero webhook signing key is not configured");
  const expected = createHmac("sha256", key).update(raw).digest(),
    actual = Buffer.from(signature ?? "", "base64");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual))
    throw new Error("Invalid Xero webhook signature");
  const payload = JSON.parse(raw),
    id = digest(raw);
  if (!store.get("webhook", id))
    store.put("webhook", id, {
      events: payload.events ?? [],
      status: "pending",
      attempts: 0,
      next: 0,
    });
  return id;
}
export function startWebhookWorker(store, xero) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      for (const job of store
        .all("webhook")
        .filter((j) => j.status === "pending" && j.next <= Date.now())
        .slice(0, 10)) {
        try {
          const conn = store.get("xero", "connection");
          if (!conn) continue;
          for (const event of job.events) {
            if (
              event.tenantId !== conn.tenant ||
              event.eventCategory !== "INVOICE"
            )
              continue;
            for (const record of store
              .all("payment")
              .filter(
                (p) =>
                  p.bill?.id === event.resourceId && p.status !== "confirmed",
              )) {
              let changed = false;
              try {
                changed =
                  (await xero.bill(event.resourceId)).versionHash !==
                  record.bill.versionHash;
              } catch {
                changed = true;
              }
              if (changed) {
                record.status = "revocation_required";
                record.history.push({
                  at: new Date().toISOString(),
                  status: "revocation_required",
                  reason:
                    "Accounting update or verification unavailable; approver must revoke onchain",
                });
                const id = record.id;
                delete record.id;
                store.put("payment", id, record);
                store.audit("xero-webhook", "revocation_required", id);
              }
            }
          }
          store.put("webhook", job.id, { ...job, status: "processed" });
        } catch {
          const attempts = job.attempts + 1;
          store.put("webhook", job.id, {
            ...job,
            attempts,
            next:
              Date.now() +
              Math.min(3600000, 1000 * 2 ** Math.min(attempts, 12)),
          });
        }
      }
    } finally {
      busy = false;
    }
  };
  tick();
  const timer = setInterval(tick, 15000);
  timer.unref();
  return () => clearInterval(timer);
}
