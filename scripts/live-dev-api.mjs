// Local stand-in for the Vercel Functions in /api (Vite proxies /api/* here).
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
const keyFile = ".demo-secrets/live-demo-keys.json";
if (existsSync(keyFile)) {
  const k = JSON.parse(readFileSync(keyFile, "utf8"));
  process.env.LIVE_RWA_ISSUER_SECRET ??= k.rwaIssuer;
  process.env.LIVE_USD_ISSUER_SECRET ??= k.usdIssuer;
  process.env.LIVE_ORACLE_SECRET ??= k.oraclePublisher;
}
const routes = {};
for (const name of ["fund", "activate", "trade", "prices", "valuation", "inflow"]) routes[name] = await import(`../api/${name}.mjs`);
const port = Number(process.env.LIVE_API_PORT ?? 8789);
createServer(async (req, res) => {
  const name = new URL(req.url, "http://x").pathname.replace(/^\/api\//, "");
  const handler = routes[name]?.[req.method];
  if (!handler) {
    res.writeHead(404).end();
    return;
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const request = new Request(`http://127.0.0.1:${port}${req.url}`, {
    method: req.method,
    headers: req.headers,
    ...(req.method === "POST" ? { body: Buffer.concat(chunks) } : {}),
  });
  const r = await handler(request);
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
  console.log(req.method, req.url, r.status);
}).listen(port, "127.0.0.1", () => console.log(`Live demo API on http://127.0.0.1:${port}`));
