import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const BARREL = "@theexperiencecompany/gaia-icons/solid-rounded";
const IMPORT = /import\s*\{([^}]+)\}\s*from\s*["']@theexperiencecompany\/gaia-icons\/solid-rounded["'];?/g;

/**
 * The icon package exports only a barrel of 5,000+ icons, which the dev server ships whole (39 MB). This rewrites each
 * `import { XIcon } from "…/solid-rounded"` to that icon's own file, so the browser loads only the icons in use.
 * Source keeps importing from the barrel, so types and the production build are unchanged.
 */
export function iconImports(): Plugin {
  // The package exports only an `import` condition, so resolve the way ESM does.
  const dir = dirname(fileURLToPath(import.meta.resolve(BARREL)));
  return {
    name: "inflight-icon-imports",
    enforce: "pre",
    transform(code, id) {
      if (!id.includes("/src/") || !code.includes(BARREL)) return null;
      return code.replace(IMPORT, (_all, names: string) =>
        names
          .split(",")
          .map((n) => n.trim())
          .filter(Boolean)
          .map((name) => `import { ${name} } from ${JSON.stringify(join(dir, `${name.replace(/Icon$/, "")}.js`))};`)
          .join("\n"),
      );
    },
  };
}
