import { readFileSync, writeFileSync, copyFileSync, mkdirSync } from "node:fs";
mkdirSync("hosting/components/generated", { recursive: true });
mkdirSync("hosting/lib/generated", { recursive: true });
let app = readFileSync("frontend/src/treasury.tsx", "utf8")
  .replace('import { createRoot } from "react-dom/client";', "")
  .replace("function App() {", "export default function App() {")
  .replace('createRoot(document.getElementById("root")!).render(<App />);', "")
  .replace(
    'JSON.parse(localStorage.getItem("treasury-pending") ?? "null")',
    'typeof window === "undefined" ? null : JSON.parse(localStorage.getItem("treasury-pending") ?? "null")',
  );
writeFileSync(
  "hosting/components/Treasury.tsx",
  ('"use client";\n' + app).trimEnd() + "\n",
);
let chain = readFileSync("frontend/src/treasury-chain.ts", "utf8").replaceAll(
  "../../lib/",
  "../lib/shared/",
);
writeFileSync("hosting/components/treasury-chain.ts", chain);
for (const name of ["treasury", "blendPool", "blendFixture"])
  for (const dest of ["hosting/components/generated", "hosting/lib/generated"])
    copyFileSync(
      `frontend/src/generated/${name}-spec.json`,
      `${dest}/${name}-spec.json`,
    );

copyFileSync("frontend/src/display.ts", "hosting/components/display.ts");
copyFileSync("frontend/src/style.css", "hosting/components/style.css");
