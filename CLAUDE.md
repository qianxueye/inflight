# inflight

A React + Vite (vite-plus, `vp`) board with a Node collector. `README.md` describes what it shows and its environment variables.

## Environment

`mise.toml` asks for Node 24, but mise is not installed on this Mac and `node` is not on the default PATH. In every shell:

```bash
export PATH="$HOME/.local/share/fnm/node-versions/v24.22.2/installation/bin:$PATH"
pnpm install --frozen-lockfile
```

`pnpm` is `/opt/homebrew/bin/pnpm`. Node runs the `.ts` files directly; there is no compile step for the collector or the scripts.

## Commands

| What | Command |
|---|---|
| Dev server (board + live collector) | `pnpm dev` |
| Type check | `pnpm exec tsc -b` |
| Lint (type-aware) | `pnpm lint` |
| Production build | `pnpm build` |
| Tests | `pnpm test` |
| Type check, lint and tests together | `pnpm check` |

- Tests are six standalone scripts in `scripts/checks/app-tests/`, each exits 0 on success: `app-mode.ts`, `review-fixes.ts`, `run-state.ts`, `target.ts`, `worklist.ts`, `spool.ts`. Run one with `node <file>`. There is no test runner; a new test script must be added to the `test` script in `package.json`.
- `scripts/checks/app-tests/mac-probe.ts` and `scripts/checks/sections.ts` are tools that take arguments and read live data. They are not tests.
- `pnpm lint` exits 0 with 7 warnings today. Do not add new ones.
- `pnpm dev` binds `127.0.0.1:5173` with `strictPort`, opens a webhook listener on 5198, and reads GitHub with the `gh` token. To try it beside a running board, set `INFLIGHT_PORT`, `INFLIGHT_WEBHOOK_PORT` and `INFLIGHT_STATE` to spare values. `/?demo` shows fixture data.
- Stop only the server you started (by its PID). The owner may have their own board running.

## Layout

- `src/model.ts`: the snapshot data model (`Snapshot`, `Pr`, `Span`, `Session`, ...). The collector writes this shape and the board reads it.
- `collector/`: Node side. `live-plugin.ts` is the Vite plugin that serves the live board (webhooks, GitHub refresh, SSE), `assemble.ts` turns GitHub and Mac data into a `Snapshot`, `push.ts` is the Mac uploader, `snapshot.ts` writes a one-off `public/snapshot.json`.
- `src/lib/`: framework-free logic shared by the board, the collector and the tests. `derive.ts` turns a snapshot into rows, sections and statuses; `pipeline.ts` holds repository and key helpers; `i18n.ts` the message lookup.
- `src/components/`: React components, each with its own `.css` beside it. `dither-kit/` is vendored by an installer (see README) and is not edited by hand, apart from the one local change the README records.
- `src/locales/`: `en.ts` and `zh-CN.ts` message catalogs.
- `scripts/`: `make-demo.ts` (`pnpm demo`), `backtest-eta.ts`, and `checks/` (tests and probes).
- `deploy/`: systemd units, install scripts and Caddyfile for the server, and the launchd plist for the Mac uploader.

## Conventions

- **Imports** use relative paths with the `.ts` / `.tsx` extension. The `@/` alias exists only for `dither-kit`. `collector/` and `scripts/` import from `src/lib/` and `src/model.ts`; `src/` never imports from `collector/`.
- **TypeScript** is `erasableSyntaxOnly` (no enums, no parameter properties) with `noUnusedLocals` and `noUnusedParameters`, because Node runs the files as they are.
- **User-facing strings** go through `t("key")` from `src/lib/i18n.ts`, never inline in a component. Add every new key to both `src/locales/en.ts` and `src/locales/zh-CN.ts`. `en.ts` defines the key set and the type check fails if `zh-CN.ts` misses one. Keys are dotted (`stage.train.queue`); a message with parameters is a function of one object.
- **Collector text** that reaches the board is a `TextRef` built with `textRef(...)`, with the English from `english(...)` kept in the plain field beside it, so a snapshot carries no language.
- **Colours** are CSS variables defined once in `src/index.css`. Stage colours are `--stage-*` there; `src/lib/stage.ts` maps each `StageKind` to them (`STAGE_FILL`, `STAGE_INK`). Do not put hex colours for stages in components.
- **Comments** say why, in full sentences. Exported functions and non-obvious constants carry a `/** ... */` line.
- **Generated and local files** stay out of commits: `public/snapshot.json`, `dist/`, `.env*`.
- **Commit subjects** are plain sentences describing the result ("Codex round labels back to white"), with no `feat:` or `fix:` prefix.

## Working rules

- One task per branch. Never commit to `main` directly.
- Never push and never open a pull request unless told to. `origin` is a personal fork; `upstream` is the owner's repository.
- Do only the task given. List unrelated problems as follow-ups instead of fixing them.
- Before reporting done, run `pnpm check`. For a change to `src/` or `vite.config.ts`, also run `pnpm build`.
- Report a failure with its command and output. Do not report done while a check fails.
