import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { iconImports } from "./collector/icon-imports.ts";
import { livePlugin } from "./collector/live-plugin.ts";
import { defineConfig, lazyPlugins } from "vite-plus";

import { DEMO_TRAIN_REPO } from "./src/lib/pipeline.ts";

const HOST = process.env.INFLIGHT_HOST ?? "127.0.0.1";
const PORT = Number(process.env.INFLIGHT_PORT ?? 5173);
/** Host names besides IP addresses (allowed by default) that may reach the board, such as the Mac's MagicDNS name. */
const ALLOWED_HOSTS = (process.env.INFLIGHT_ALLOWED_HOSTS ?? "").split(",").filter(Boolean);
if (HOST === "0.0.0.0" || HOST === "::") throw new Error("INFLIGHT_HOST must be one address, never all interfaces");

// https://vite.dev/config/
export default defineConfig({
  define: {
    __INFLIGHT_TRAIN_REPO__: JSON.stringify(process.env.VITE_INFLIGHT_DEMO === "1" ? DEMO_TRAIN_REPO : process.env.INFLIGHT_TRAIN_REPO?.trim() ?? ""),
  },
  fmt: {},
  lint: {
    plugins: ["react", "typescript", "oxc"],
    rules: {
      "react/rules-of-hooks": "error",
      "react/only-export-components": [
        "warn",
        {
          allowConstantExport: true,
        },
      ],
      "vite-plus/prefer-vite-plus-imports": "error",
    },
    options: {
      typeAware: true,
      typeCheck: true,
    },
    jsPlugins: [
      {
        name: "vite-plus",
        specifier: "vite-plus/oxlint-plugin",
      },
    ],
  },
  // The board carries agent transcripts: loopback by default, or one address INFLIGHT_HOST names (this Mac's tailnet address).
  server: { host: HOST, port: PORT, strictPort: true, allowedHosts: ALLOWED_HOSTS },
  preview: { host: HOST, port: PORT, strictPort: true, allowedHosts: ALLOWED_HOSTS },
  // The icon barrel is rewritten to per-icon files (see icon-imports.ts), so it is never pre-bundled whole.
  optimizeDeps: { exclude: ["@theexperiencecompany/gaia-icons"] },
  // The same "@/..." alias tsconfig.app.json declares, for the Dither Kit components.
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  plugins: lazyPlugins(() => [iconImports(), react(), tailwindcss(), livePlugin()]),
});
