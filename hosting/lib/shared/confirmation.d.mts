type Result = { hash: string; stage: "confirmed" | "pending" | "failed" };
export function waitForConfirmation(hash: string, read: (hash: string) => Promise<Result>, delay: () => Promise<void>, attempts?: number): Promise<Result>;
