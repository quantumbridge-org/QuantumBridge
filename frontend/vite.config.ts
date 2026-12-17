import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import deployment from "../config/protocol-v2.json";
import { rc1QrlChainId } from "../config/qrl-networks.mjs";

// Dev-only RPC proxies: the QRL node has no CORS headers and the page is
// http://localhost, so both legs are reached same-origin through Vite.
// A build can be served under a sub-path so a previous release stays
// reachable on the same origin after a contract cutover: local swap state is
// per origin, so /v2/ reads exactly the records its own deployment wrote.
// Vite exposes this as import.meta.env.BASE_URL, which src/config.ts reads.
const basePath = (() => {
  const raw = process.env["VITE_BASE_PATH"];
  if (raw === undefined || raw === "" || raw === "/") return "/";
  if (!/^\/[A-Za-z0-9][A-Za-z0-9._~-]*(\/[A-Za-z0-9._~-]+)*\/?$/.test(raw)) {
    throw new Error("VITE_BASE_PATH must be an absolute path, for example /v2/");
  }
  return raw.endsWith("/") ? raw : `${raw}/`;
})();

// Keep the resolved RPC URLs server-side for the RC1 rehearsal.
function rpcUpstream(override: string | undefined, fallback: string) {
  const url = new URL(override ?? fallback);
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username ||
    url.password ||
    url.hash
  ) {
    throw new Error("Invalid development RPC upstream URL");
  }
  return {
    target: url.origin,
    changeOrigin: true,
    rewrite: () => url.pathname + url.search,
  };
}

export default defineConfig({
  base: basePath,
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": path.resolve(path.dirname(fileURLToPath(import.meta.url)), "src") },
  },
  server: {
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8091",
        changeOrigin: true,
      },
      "/rpc/qrl": {
        ...rpcUpstream(
          process.env.QB_QRL_RPC,
          deployment.qrlChainId === rc1QrlChainId
            ? "https://rc1-rpc.qrl.dev:8545"
            : "https://qrlwallet.com/api/qrl-rpc/testnet",
        ),
        configure: (proxy) => {
          // This server-side development proxy owns its upstream request.
          proxy.on("proxyReq", (request) => request.removeHeader("origin"));
        },
      },
      // Must precede /rpc/sepolia: Vite proxy keys prefix-match in order.
      "/rpc/sepolia-logs": rpcUpstream(
        process.env.QB_SEPOLIA_LOGS_RPC,
        "https://rpc.sepolia.ethpandaops.io",
      ),
      "/rpc/sepolia": rpcUpstream(
        process.env.QB_SEPOLIA_RPC,
        "https://ethereum-sepolia-rpc.publicnode.com",
      ),
    },
  },
});
