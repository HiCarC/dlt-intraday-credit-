import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// Entry paths relative to this file, so Vite can run from the repo root or frontend/.
const here = (f: string) =>
  decodeURIComponent(new URL(f, import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, "$1");
export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      input: {
        main: here("index.html"),
        classic: here("classic.html"),
        walletSetup: here("freighter-test.html"),
        freeAssets: here("free-testnet.html"),
      },
    },
  },
  define: { global: "globalThis" },
  server: {
    host: "127.0.0.1",
    port: 5174,
    strictPort: true,
    proxy: {
      "/api/treasury": "http://127.0.0.1:8788",
      "/api": "http://127.0.0.1:8789",
    },
    fs: {
      allow: [".."],
      deny: [
        ".env",
        ".env.*",
        "**/*.{crt,pem}",
        "**/.git/**",
        "**/.demo-secrets/**",
        "**/.operator-secrets/**",
        "**/.treasury-data/**",
        "**/.stellar/**",
      ],
    },
  },
});
