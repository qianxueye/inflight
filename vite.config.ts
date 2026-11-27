import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { livePlugin } from "./collector/live-plugin.ts";
import { defineConfig, lazyPlugins } from "vite-plus";

// https://vite.dev/config/
export default defineConfig({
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
  // The board is reached on the tailnet by its domain (and the ts.net name), so both hosts must be allowed.
  server: { allowedHosts: [".ts.net", "inflight.aryanranderiya.com"] },
  plugins: lazyPlugins(() => [react(), tailwindcss(), livePlugin()]),
});
