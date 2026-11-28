import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { iconImports } from "./collector/icon-imports.ts";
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
  // Production serves the built bundle through `vp preview`, behind the same hosts.
  preview: { allowedHosts: [".ts.net", "inflight.aryanranderiya.com"] },
  // The icon barrel is rewritten to per-icon files (see icon-imports.ts), so it is never pre-bundled whole.
  optimizeDeps: { exclude: ["@theexperiencecompany/gaia-icons"] },
  // The same "@/..." alias tsconfig.app.json declares, for the Dither Kit components.
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  plugins: lazyPlugins(() => [iconImports(), react(), tailwindcss(), livePlugin()]),
});
