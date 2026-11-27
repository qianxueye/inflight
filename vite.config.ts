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
  // The board is reached through Tailscale serve, so the tailnet hostname must be allowed.
  server: { allowedHosts: [".ts.net"] },
  plugins: lazyPlugins(() => [react(), tailwindcss(), livePlugin()]),
});
