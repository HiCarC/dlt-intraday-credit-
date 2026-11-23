// One animated sequence diagram that tells the whole story. Lanes are the participants; each
// settled transaction adds a row (time runs down), drawn with its arrows and a moving token.
// Steps not yet done are shown as faint "planned" rows, so the full use case is visible upfront.

const W = 760;
const LANES = [
  { id: "dealer", name: "Dealer", sub: "sells the bond" },
  { id: "bankA", name: "Bank A", sub: "you" },
  { id: "cb", name: "Central bank", sub: "ECMS · T2" },
  { id: "bankB", name: "Bank B", sub: "payee" },
] as const;
type Lane = (typeof LANES)[number]["id"];
const X: Record<Lane, number> = { dealer: 95, bankA: 285, cb: 475, bankB: 665 };
const HEAD = 78;
const ROW = 72;

export type Leg = { from: Lane; to: Lane; kind: "bond" | "cash" | "line"; label: string };
export type FlowRow = { key: string; title: string; legs: Leg[]; hash?: string; note?: string; planned?: boolean; fresh?: boolean };

const m = (n: number) => (n >= 1e6 ? `€${String(+(n / 1e6).toFixed(2))}m` : `€${Math.round(n).toLocaleString("en-US")}`);
export const money = m;

/** Rows for the four steps, used both for real events and for the planned preview. */
export const PLAN: Record<string, FlowRow> = {
  buy: {
    key: "plan-buy",
    title: "1 · Buy the bond · DvP",
    planned: true,
    legs: [
      { from: "dealer", to: "bankA", kind: "bond", label: "ESM note" },
      { from: "bankA", to: "dealer", kind: "cash", label: "cash" },
    ],
  },
  lock: {
    key: "plan-lock",
    title: "2 · Pledge to the central bank",
    planned: true,
    legs: [
      { from: "bankA", to: "cb", kind: "bond", label: "ESM note" },
      { from: "cb", to: "bankA", kind: "line", label: "credit line" },
    ],
  },
  pay: {
    key: "plan-pay",
    title: "3 · Pay Bank B with intraday credit",
    planned: true,
    legs: [
      { from: "cb", to: "bankA", kind: "cash", label: "credit" },
      { from: "bankA", to: "bankB", kind: "cash", label: "payment" },
    ],
  },
  repay: {
    key: "plan-repay",
    title: "4 · End of day: repay, get the bond back",
    planned: true,
    legs: [
      { from: "bankA", to: "cb", kind: "cash", label: "repay" },
      { from: "cb", to: "bankA", kind: "bond", label: "ESM note" },
    ],
  },
};

function Arrow({ leg, y, i }: { leg: Leg; y: number; i: number }) {
  const x1 = X[leg.from],
    x2 = X[leg.to];
  const dir = Math.sign(x2 - x1);
  const a = x1 + dir * 10,
    b = x2 - dir * 12;
  const len = Math.abs(b - a);
  const mid = (a + b) / 2;
  return (
    <g className={`leg ${leg.kind}`} style={{ ["--len" as string]: `${len}`, ["--dx" as string]: `${b - a}px`, ["--delay" as string]: `${i * 0.35}s` }}>
      <line x1={a} x2={b} y1={y} y2={y} markerEnd={`url(#mk-${leg.kind})`} />
      <text x={mid} y={y - 6} textAnchor="middle">
        {leg.label}
      </text>
      <g className="tok" transform={`translate(${a} ${y})`}>
        <circle r={7} />
        <text y={3.5} textAnchor="middle">
          {leg.kind === "bond" ? "B" : "€"}
        </text>
      </g>
    </g>
  );
}

export function Flow({
  rows,
  head,
  txUrl,
}: {
  rows: FlowRow[];
  head?: Partial<Record<Lane, string>>;
  txUrl: (h: string) => string;
}) {
  const H = HEAD + Math.max(1, rows.length) * ROW + 16;
  // Highlight the participants of the latest transaction (or of the next planned step).
  const focus = [...rows].reverse().find((r) => !r.planned) ?? rows.find((r) => r.planned);
  const active = new Set<Lane>(focus?.legs.flatMap((l) => [l.from, l.to]) ?? []);
  return (
    <figure className="flow" aria-label="Sequence of the use case">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Who sends what to whom, step by step">
        <defs>
          {(["bond", "cash", "line"] as const).map((k) => (
            <marker key={k} id={`mk-${k}`} className={`mk ${k}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" />
            </marker>
          ))}
        </defs>
        {LANES.map((l) => (
          <g key={l.id} className={`lane ${l.id} ${active.has(l.id) ? "active" : ""}`}>
            <line className="life" x1={X[l.id]} x2={X[l.id]} y1={HEAD - 8} y2={H - 8} />
            <rect x={X[l.id] - 78} y={6} width={156} height={HEAD - 18} rx={4} />
            <text className="name" x={X[l.id]} y={28} textAnchor="middle">
              {l.name}
            </text>
            <text className="sub" x={X[l.id]} y={46} textAnchor="middle">
              {head?.[l.id] ?? l.sub}
            </text>
          </g>
        ))}
        {rows.map((r, i) => {
          const y0 = HEAD + i * ROW;
          const n = r.legs.length;
          return (
            <g key={r.key} className={`row ${r.planned ? "planned" : "done"} ${r.fresh ? "fresh" : ""}`}>
              <text className="title" x={8} y={y0 + 14}>
                {r.title}
                {r.note && <tspan className="note"> · {r.note}</tspan>}
              </text>
              {r.hash && (
                <a href={txUrl(r.hash)} target="_blank" rel="noreferrer">
                  <text className="tx" x={W - 8} y={y0 + 14} textAnchor="end">
                    tx {r.hash.slice(0, 6)} ↗
                  </text>
                </a>
              )}
              {r.legs.map((leg, j) => (
                <Arrow key={j} leg={leg} i={j} y={y0 + 44 + (n > 1 ? (j - (n - 1) / 2) * 18 : 0)} />
              ))}
            </g>
          );
        })}
      </svg>
      <figcaption>
        <span className="key bond">B</span> bond (ESM note)
        <span className="key cash">€</span> central bank money
        <span className="key line" /> credit line
      </figcaption>
    </figure>
  );
}
