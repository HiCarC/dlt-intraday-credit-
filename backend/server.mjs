// Local development adapter for the same Fetch/D1 service deployed on Sites.
import { createServer } from "node:http";
import { readFileSync, existsSync, mkdirSync, chmodSync } from "node:fs";
import { handleApi } from "../hosting/lib/api.mjs";
import { localD1 } from "./d1-local.mjs";
const m = JSON.parse(
  readFileSync(
    process.env.TREASURY_MANIFEST ?? "deployments/blend-product-testnet.json",
    "utf8",
  ),
);
mkdirSync(".treasury-data", { recursive: true, mode: 0o700 });
const filename = `.treasury-data/${m.contracts.controller}.sqlite`;
const DB = localD1(filename);
chmodSync(filename, 0o600);
const keys = existsSync(".demo-secrets/blend-product-keys.json")
  ? JSON.parse(readFileSync(".demo-secrets/blend-product-keys.json", "utf8"))
  : {};
const env = {
  DB,
  DEMO_GUARDIAN_SEED: process.env.DEMO_GUARDIAN_SEED ?? keys.guardian,
  DEMO_ORACLE_SEED: process.env.DEMO_ORACLE_SEED ?? keys.oraclePublisher,
};
createServer(async (req, res) => {
  try {
    const body = [];
    for await (const chunk of req) {
      body.push(chunk);
      if (body.reduce((a, b) => a + b.length, 0) > 16384) {
        res.writeHead(413);
        res.end();
        return;
      }
    }
    const request = new Request(
      `${process.env.TREASURY_ORIGIN ?? "http://127.0.0.1:5174"}${req.url}`,
      {
        method: req.method,
        headers: req.headers,
        ...(!["GET", "HEAD"].includes(req.method)
          ? { body: Buffer.concat(body) }
          : {}),
      },
    );
    const result = await handleApi(request, env, m);
    res.writeHead(result.status, Object.fromEntries(result.headers));
    res.end(Buffer.from(await result.arrayBuffer()));
  } catch (e) {
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: e.message }));
  }
}).listen(Number(process.env.TREASURY_PORT ?? 8788), "127.0.0.1", () =>
  console.log("Local Blend API ready on loopback; testnet only"),
);
