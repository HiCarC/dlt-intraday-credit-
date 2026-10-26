import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// Persist the original quotes before a markdown, including their observation time.
export async function withPriceRecovery(path, snapshot, publish, run) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(path, JSON.stringify(snapshot, null, 2) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
  } catch (error) {
    if (error.code === "EEXIST")
      throw Error(
        `Pending price recovery at ${path}; run pnpm demo:restore first.`,
        { cause: error },
      );
    throw error;
  }
  let result;
  try {
    result = await run();
  } catch (error) {
    try {
      await restorePriceRecovery(path, publish);
    } catch (restorationError) {
      throw new AggregateError(
        [error, restorationError],
        `Liquidation failed and price restoration failed. The reduced price may remain active. Recovery data remains at ${path}; run pnpm demo:restore when testnet RPC is available.`,
        { cause: error },
      );
    }
    throw error;
  }
  // A successful demo deliberately keeps the markdown until demo:refresh.
  unlinkSync(path);
  return result;
}

export async function restorePriceRecovery(path, publish) {
  const snapshot = JSON.parse(readFileSync(path, "utf8"));
  await publish(snapshot);
  // Keep the snapshot until publication is confirmed.
  unlinkSync(path);
}
