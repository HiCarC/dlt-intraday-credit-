import { writeFileSync, copyFileSync, existsSync, mkdirSync } from "node:fs";
const artifacts = [];
const entries = [
  [
    "Compiled Worker/D1 authentication checks",
    "evidence/blend-worker-preview.json",
  ],
  [
    "Both debt routes — CLI testnet proof",
    "evidence/treasury-testnet-latest.json",
  ],
  [
    "Authorized agent and guardian incident proof",
    "evidence/blend-product-incidents.json",
  ],
  [
    "Native agent and borrower-freeze checks",
    "evidence/blend-agent-check.json",
  ],
  ["Standard Blend auction proof", "evidence/treasury-auction.json"],
  ["Atomic transfer failure rollback", "evidence/treasury-rollback.json"],
  ["Browser adapter execution", "evidence/treasury-browser.json"],
  ["Release gates and code identities", "evidence/blend-product-release.json"],
];
for (const [title, path] of entries)
  if (existsSync(path))
    artifacts.push({ title, href: `/evidence/${path.split("/").at(-1)}` });
const video = existsSync("evidence/blend-product-demo.webm");
for (const dir of ["hosting/public/evidence", "frontend/public/evidence"]) {
  mkdirSync(dir, { recursive: true });
  for (const [, path] of entries)
    if (existsSync(path))
      copyFileSync(path, `${dir}/${path.split("/").at(-1)}`);
  if (video)
    copyFileSync("evidence/blend-product-demo.webm", `${dir}/demo.webm`);
  writeFileSync(
    `${dir}/index.json`,
    JSON.stringify(
      {
        status:
          "Testnet prototype. CLI, adapter, native-wallet and hosted acceptance are reported separately; see release gates. The recording uses an automated wallet adapter, not native Freighter.",
        artifacts,
        video: video ? "/evidence/demo.webm" : null,
      },
      null,
      2,
    ) + "\n",
  );
}
