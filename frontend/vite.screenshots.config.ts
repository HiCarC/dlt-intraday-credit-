// Screenshot-only build: serves the app with chain reads replaced by a fixture snapshot.
// Used by scripts/ui-screenshots.mjs; production code carries no fixture hooks.
import { defineConfig, mergeConfig, type Plugin } from "vite";
import { fileURLToPath } from "node:url";
import base from "./vite.config";
const fixture = fileURLToPath(
  new URL("./screenshots/chain-fixture.ts", import.meta.url),
);
const swapChain: Plugin = {
  name: "screenshot-chain-fixture",
  enforce: "pre",
  resolveId(source, importer) {
    if (source === "./treasury-chain" && importer?.endsWith("/src/treasury.tsx"))
      return fixture;
  },
};
export default mergeConfig(
  base,
  defineConfig({ plugins: [swapChain], server: { port: 5192, proxy: {} } }),
);
