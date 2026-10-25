// Bundle a bounded set of public proof artifacts; never copy the repository root.
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  copyFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
const root = "frontend/public/submission";
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
const paths = [
  [
    "Contract and testnet verification",
    "docs/evidence/final2-verification.json",
  ],
  [
    "Installed Freighter transaction proof",
    "docs/evidence/final2-freighter.json",
  ],
  ["Independent contract review", "docs/findings/contract-review.md"],
  ["Issuer and token behavior findings", "docs/findings/wp0.md"],
  [
    "Testnet scenarios — first complete run",
    "docs/evidence/2026-10-25T18-25-56.548Z/manifest.json",
  ],
  [
    "Testnet scenarios — second complete run",
    "docs/evidence/2026-10-25T18-45-09.941Z/manifest.json",
  ],
  [
    "Clean product local checks",
    "docs/evidence/clean-product-local-checks.json",
  ],
  ["Clean product browser checks", "docs/evidence/clean-product-browser.json"],
  [
    "Hosted-build and network boundary checks",
    "docs/evidence/clean-product-submission-checks.json",
  ],
];
const artifacts = [];
for (const [title, path] of paths) {
  if (!existsSync(path)) continue;
  const filename = `${artifacts.length + 1}-${path.split("/").at(-1)}`;
  copyFileSync(path, join(root, filename));
  artifacts.push({ title, source: path, href: `/submission/${filename}` });
}
const proof = JSON.parse(
  readFileSync("docs/evidence/final2-verification.json", "utf8"),
);
const cleanProof = existsSync("docs/evidence/clean-product-browser.json")
  ? JSON.parse(readFileSync("docs/evidence/clean-product-browser.json", "utf8"))
  : null;
const video = cleanProof?.completed
  ? cleanProof.backupVideo
  : proof.backupVideo;
if (video && existsSync(video))
  copyFileSync(video, join(root, "backup-demo.webm"));
const poster = cleanProof?.completed
  ? cleanProof.manifest.replace("manifest.json", "treasury.png")
  : "docs/evidence/browser-1792955494911/treasury.png";
if (existsSync(poster)) copyFileSync(poster, join(root, "demo-preview.png"));
writeFileSync(
  join(root, "index.json"),
  JSON.stringify(
    {
      interfaceVersion: "final-2",
      evidenceNetwork: "testnet",
      artifacts,
      recording:
        video && existsSync(video) ? "/submission/backup-demo.webm" : null,
      poster: existsSync(poster) ? "/submission/demo-preview.png" : null,
      recordingNote: cleanProof?.completed
        ? "Clean-product browser demonstration with a local wallet-protocol adapter and real testnet settlement. Installed Freighter proof is linked separately."
        : "Recorded final-2 contract demonstration before branch cleanup. It is testnet evidence, not a mainnet execution.",
    },
    null,
    2,
  ) + "\n",
);
console.log(
  `Bundled ${artifacts.length} public evidence files and the available backup recording.`,
);
