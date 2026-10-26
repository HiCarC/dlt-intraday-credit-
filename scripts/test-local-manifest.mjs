import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, StrKey } from "@stellar/stellar-sdk";

const frontend = JSON.parse(
  readFileSync(new URL("../frontend/public/deployment.json", import.meta.url)),
);
const base = JSON.parse(
  readFileSync(
    new URL("../deployments/blend-product-testnet.json", import.meta.url),
  ),
);
// Keep the manifests distinct even if a fixture deployment later mirrors them.
base.contracts.controller = StrKey.encodeContract(Buffer.alloc(32, 1));
base.business = Keypair.random().publicKey();
base.approver = Keypair.random().publicKey();

for (const override of [false, true]) {
  test(
    `local API uses ${override ? "the explicit manifest" : "the frontend manifest by default"}`,
    { timeout: 10000 },
    async (t) => {
      const cwd = mkdtempSync(join(tmpdir(), "treasury-manifest-"));
      t.after(() => rmSync(cwd, { recursive: true, force: true }));
      for (const dir of ["frontend/public", "deployments"])
        mkdirSync(join(cwd, dir), { recursive: true });
      writeFileSync(
        join(cwd, "frontend/public/deployment.json"),
        JSON.stringify(frontend),
      );
      writeFileSync(
        join(cwd, "deployments/blend-product-testnet.json"),
        JSON.stringify(base),
      );
      const socket = createServer();
      socket.listen(0, "127.0.0.1");
      await once(socket, "listening");
      const port = socket.address().port;
      await new Promise((resolve) => socket.close(resolve));
      const env = {
        ...process.env,
        TREASURY_PORT: String(port),
        TREASURY_LOCAL_UPKEEP: "0",
        TREASURY_ORIGIN: "http://127.0.0.1:5174",
      };
      delete env.TREASURY_MANIFEST;
      if (override)
        env.TREASURY_MANIFEST = "deployments/blend-product-testnet.json";
      const child = spawn(
        process.execPath,
        [fileURLToPath(new URL("../backend/server.mjs", import.meta.url))],
        {
          cwd,
          env,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      const exit = once(child, "exit");
      t.after(async () => {
        child.kill();
        await exit;
      });
      let stderr = "";
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      await Promise.race([
        once(child.stdout, "data"),
        exit.then(([code]) => {
          throw Error(`API exited (${code}): ${stderr}`);
        }),
      ]);
      const url = `http://127.0.0.1:${port}/api/treasury`;
      const status = await fetch(`${url}/status`).then((r) => r.json());
      const expected = override ? base : frontend;
      assert.equal(status.controller, expected.contracts.controller);
      for (const role of ["business", "approver"]) {
        const challenge = await fetch(`${url}/challenge`, {
          method: "POST",
          headers: {
            origin: "http://127.0.0.1:5174",
            "content-type": "application/json",
          },
          body: JSON.stringify({ address: expected[role] }),
        });
        assert.equal(challenge.status, 200, await challenge.text());
      }
    },
  );
}
