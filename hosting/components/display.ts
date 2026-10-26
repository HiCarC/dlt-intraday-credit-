// Demo label only. Transactions and wallet trustlines retain the SIMRWA code.
export const assetLabel = (value: string) =>
  value.replace(/^SIMRWA(?=$| — )/, "SIMTBILL");

export function format(value: unknown) {
  if (typeof value !== "bigint") return String(value ?? "—");
  const magnitude = value < 0n ? -value : value;
  const whole = magnitude / 10_000_000n;
  const fraction = (magnitude % 10_000_000n)
    .toString()
    .padStart(7, "0")
    .replace(/0+$/, "");
  const text = fraction ? `${whole}.${fraction}` : whole.toString();
  return value < 0n ? `-${text}` : text;
}
export const amount = (v: string) => {
  if (!/^\d+(\.\d{1,7})?$/.test(v))
    throw new Error("Enter a positive amount with at most 7 decimals.");
  const [whole, fraction = ""] = v.split(".");
  const n = BigInt(whole) * 10_000_000n + BigInt(fraction.padEnd(7, "0"));
  if (n <= 0n) throw new Error("Amount must be positive.");
  return n;
};
export const short = (v: string) =>
  v ? `${v.slice(0, 7)}…${v.slice(-5)}` : "Disconnected";
export const pretty = (v: unknown) =>
  JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2);
