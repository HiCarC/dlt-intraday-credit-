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
// Display-only digit grouping; never feed the result back into amount().
export const grouped = (value: unknown) =>
  format(value).replace(/^(-?\d+)/, (w) =>
    w.replace(/\B(?=(\d{3})+(?!\d))/g, ","),
  );
export const utc = (at: Date | string | number) =>
  new Date(at).toISOString().replace("T", " ").slice(0, 16) + " UTC";
export function until(seconds: bigint | string | number, now = Date.now()) {
  const left = Number(seconds) - Math.floor(now / 1000),
    span = Math.abs(left);
  const text =
    span >= 86400
      ? `${Math.floor(span / 86400)}d ${Math.floor((span % 86400) / 3600)}h`
      : span >= 3600
        ? `${Math.floor(span / 3600)}h ${Math.floor((span % 3600) / 60)}m`
        : `${Math.max(1, Math.floor(span / 60))}m`;
  return left > 0 ? `in ${text}` : `${text} ago`;
}
