import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      input: {
        main: "index.html",
        walletSetup: "freighter-test.html",
        freeAssets: "free-testnet.html",
      },
    },
  },
  define: { global: "globalThis" },
  server: {
    host: "127.0.0.1",
    port: 5174,
    strictPort: true,
    proxy: { "/api/treasury": "http://127.0.0.1:8788" },
    fs: {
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
