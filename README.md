# inflight

One timeline of every pull request on its way to production: which agent session is on it, where it is (checks, merge queue, master build, deploy), how long each stage is taking against the last week, and when it should be live.

Each row is a PR. The rail is the PR's life; stages sit on it, dashed segments are forecasts from recent runs, and the thin line underneath shows when a local agent (Conductor, Claude Code, OpenCode) was working that branch.

## Run it

```bash
pnpm install
pnpm collect        # writes public/snapshot.json from GitHub + local agent sessions
pnpm dev
```

`pnpm collect [hours]` reads:

- GitHub, through the `gh` CLI: PRs, CI runs and jobs, merge-queue runs, master runs and their deploy jobs.
- Conductor's local database (tab titles, workspace folders, linked PRs).
- Claude Code transcripts in `~/.claude/projects` (branch per message, commit, push and local check timings).
- OpenCode's local database.

The repository it watches is `REPO` in `collector/snapshot.ts`.

## Keys

`j` / `k` move between PRs, `Esc` closes the panel, `n` jumps to now, `+` / `-` or Cmd + scroll zoom.
