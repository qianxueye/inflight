import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Plugin } from "vite";

const BARREL = "@theexperiencecompany/gaia-icons/solid-rounded";
const IMPORT = /import\s*\{([^}]+)\}\s*from\s*["']@theexperiencecompany\/gaia-icons\/solid-rounded["'];?/g;

/**
 * The icon package exports only a barrel of 5,000+ icons, which the dev server ships whole (39 MB). This rewrites each
 * `import { XIcon } from "…/solid-rounded"` to that icon's own file, so the browser loads only the icons in use.
 * Source keeps importing from the barrel, so types and the production build are unchanged.
 */
export function iconImports(): Plugin {
  const dir = join(dirname(createRequire(import.meta.url).resolve(BARREL)));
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
