[![inflight](public/og.png)](https://inflight-demo.heygaia.io)

# inflight

One timeline of every pull request on its way to production: which agent is on it, where it is (checks, merge queue, master build, deploy), how long each stage is taking against recent runs, and when it should be live. Built for a second display: glanceable, live, and honest about what it does not know.

**[Live demo](https://inflight-demo.heygaia.io)** (made-up data)

Each row is a PR. The rail is the PR's life; stages sit on it, dashed parts are forecasts, and the thin line underneath shows when a local agent (Conductor, Claude Code, OpenCode) was working that branch.

Click a row to see its path to production and the agent conversation. Click a run on the rail to see its job graph and longest dependency chain.

## What it shows

### The board

- **Sections by where a PR is**: Shipping, Merge queue, Ready not queued, Checks running, Failing, In review, Agents working, Drafts, then Shipped and Quiet folded at the bottom. Group by stage, by agent conversation, or not at all; order by merge status, last activity, created, or number (Display menu).
- **Stages on the rail**, each in its own colour: checks (grey), green and waiting to be queued (green), merge queue (indigo), master build (turquoise), deploy and live in production (blue), failures (red), runs a newer push cancelled (outline), local checks (warm grey, under the bar); merged is violet. A merge-queue entry with nothing building it gets a faint bar for the wait ("waiting · 8m").
- **Forecasts as dashes** from now to when the PR should be live: "merges in 8m", then "build + deploy 25m", adding up to the "live in 33m" after them. A stage already slower than 9 in 10 recent runs turns amber; red is only for failures. Anything still in progress (a run, a deploy, a queue entry waiting for its build) is one pill: solid up to now for the time it has taken, then a [Dither Kit](https://tripwire.sh/dither-kit) gradient thinning toward where it should end, so elapsed and remaining read as one thing.
- **Markers** for opened, added to and ejected from the queue, merged, and deployed; globes on the time axis for each production deploy. Only now and the day boundary run down the board as lines.
- **Stacks** drawn as a thin line in the stack's colour joining the PR icons, numbered bottom first; a PR higher up says it lands with its stack.
- **Agents**: the session on each PR (tool icon and tab title), a shimmering title when an agent is on the branch right now, and where a linked agent is otherwise (idle, waiting for you, on another branch). An agent counts as on a branch when its session runs on that branch, or when a command it started (a test stack, a CI watch) is still running in the branch's worktree, which catches background agents whose transcripts go quiet during a long command.
- **Fold rounds**: a round on a branch of its own that is for an open PR shows on that PR's row, with its sessions: the PR its dispatcher named (`pr` in its spool events), else the open PR whose head the branch builds on (the nearest of a stack). A branch that is a PR head itself keeps its own row.
- **Shipped rows** stay compact; hovering the title shows the state and every agent that worked on it. A PR whose master run was cancelled by a newer push reads as shipped by the run that deployed it.

### Every mark explains itself

Hover anything: an agent's activity line (when it worked, what it committed, pushed and checked, what was said), a stage (when, how long, usual and slow times, failed and slowest jobs), a forecast (what is running, how long against usual, which jobs are taking the time, when each step lands), a chip (ejections and why, the whole stack, review threads), an agent (folder, model, last words, cost, context), a section header and its summary, or a count in the top bar (which PRs, and why).

### Top bar

- **Need you**: PRs only a person can move: ready but not queued, failing with nobody fixing them, or holding review threads.
- **Next live**, with how far off "live in" times have been (see Estimates).
- **Landed**, with what production runs now, image by image.
- **Where PR time went** over the last 24 hours: ready not queued, checks, queue, red waiting on a fix, shipping.
- **Freshness**: GitHub, the Mac's agent data and the live stream each report their age; the board dims when GitHub or the stream is behind instead of passing old data off as live.
- **Refresh**, whose tooltip shows the server's GitHub refresh step by step with each step's time, open while it runs.

### Deploys and images

- Deploy details include the commit, associated PRs and any image information reported by the collector.
- For a configured Demo host, the uploader reads running containers over SSH and associates their images with releases.

### Estimates

- Each run's end comes from its real job graph (ci.yml's `needs`), with every job's remaining time taken from its own history: the median of what past runs that got this far still needed. A job running long gets a longer estimate instead of "any minute".
- Queue entries merge in order, behind GitHub's build slots; then master's build and the deploy at their usual times.
- A backtest replays every finished run at 25, 50 and 75 percent, each without its own jobs in the history, to calibrate the estimates and report their error band.
- The server also writes down what the board shows every two minutes and scores it against what happened (the deploy, or a green finish); the "±3m" next to Next live is that live score over the last day.

### Views and keys

Zoom and scroll, grouping and ordering are remembered per browser; the timeline is saved relative to now, so a reload follows the clock. It ends just past the last expected live time.

`j` / `k` (or arrows) move between PRs, `Esc` closes the panel, `n` jumps to now, `+` / `-` or Cmd + scroll (or pinch) zoom, `g` switches grouping between stage and conversation.

## How it runs

```
GitHub ── webhooks ──▶ cloudflared quick tunnel ──▶ webhook listener (127.0.0.1:5198)
                                                         │
Mac uploader ── POST /api/local every 10s ──▶  Vite dev server + live plugin  ── SSE /api/stream ──▶ browser
                                                         │
                         GitHub API (on refresh)
```

- **Server** (`collector/live-plugin.ts`, attached to `vp preview` serving the production build, and to `vp dev` while developing): job and run webhooks patch the board at once; PR, queue and review events trigger a debounced re-read; a five-minute poll catches anything missed. Clients hear about changes at most once a second, with a heartbeat so the board can tell a quiet stream from a dead one. State (GitHub data, the Mac's data, the estimate log) is saved to disk atomically so a restart picks up where it left off.
- **Mac uploader** (`collector/push.ts`): reads Conductor's database, Claude Code transcripts (subagents included), OpenCode's database, each open PR's worktree (unpushed and uncommitted changes, behind master, conflicts with master) and agent commands running in those worktrees, and posts them to the server.
- **Run reports**: a dispatcher can report a run's start and end instead of waiting for the next status read (every minute, plus the build nodes' own cache). It writes one JSON file per event into `INFLIGHT_EVENTS_DIR`, to a temporary name first and then renamed to `*.json`; the uploader reads the folder on every pass and wakes as soon as a file lands. The status read stays the record: a report gives way once a read taken after it shows the run, or after ten minutes.

  ```json
  {"kind": "start", "at": "2026-11-30T16:00:00Z",
   "run": {"repo": "atc", "task": "fix-12", "state": "running", "started": "2026-11-30T16:00:00Z",
           "branch": "fix/12", "wt": "/path/to/worktree", "host": "node-1", "pid": 4242, "model": "gpt-6.2-sol", "effort": "high"}}
  ```

  `kind` is `start` or `end`; an end carries the final `state` (`done` or `failed`) and `elapsed_s`. `repo`, `task`, `state` and `started` are required, the rest optional.
- **Cloud sessions**: Claude Code sessions in Anthropic's cloud have no transcript on any machine the uploader reads, so their hooks report instead. With `INFLIGHT_CLOUD_SECRET` set, the server opens one route, `POST /api/cloud-agent`, on its own port (`INFLIGHT_CLOUD_PORT`, default 5199, bound to 127.0.0.1); put an ingress (a tunnel route) in front of that port only. A request needs `Authorization: Bearer <INFLIGHT_CLOUD_SECRET>` and names a repository whose owner the board watches; it carries the session id, event, repository, branch and model, never prompt text. A working session that sends nothing for 30 minutes shows as unknown, since a paused cloud VM may never send its end.
  - In each repository whose cloud sessions should show, copy `deploy/cloud-hook/inflight-cloud-hook.mjs` to `.claude/hooks/` and merge `deploy/cloud-hook/settings.json` into `.claude/settings.json`. The hook does nothing outside a cloud session (`CLAUDE_CODE_REMOTE` unset) or without `INFLIGHT_CLOUD_URL`, prints nothing and always exits 0.
  - In the cloud environment, set `INFLIGHT_CLOUD_URL` to the ingress URL of `/api/cloud-agent`, and store the secret as a network secret for that host (Bearer), so the key is added by the environment's proxy and never enters the session.
- **Mac**: `deploy/launchd/com.inflight.push.plist` keeps the uploader running; fill in `__NODE__`, `__HOME__` and `__SERVER__`, copy it to `~/Library/LaunchAgents/` and `launchctl load` it.

### Configuration

| Variable | Where | What |
|---|---|---|
| `INFLIGHT_WEBHOOK_SECRET` | server, tunnel | HMAC secret GitHub signs webhooks with |
| `INFLIGHT_WEBHOOK_PORT` | server, tunnel | webhook listener port (default 5198) |
| `INFLIGHT_STATE` | server | saved state file (default `~/.cache/inflight/state.json`) |
| `GITHUB_TOKEN` | server, CLI | GitHub token; defaults to `gh auth token` |
| `INFLIGHT_APP_ID`, `INFLIGHT_APP_KEY_FILE` | server | GitHub App id and private key file; when both are set, each owner is read with its installation's token instead of `GITHUB_TOKEN` |
| `CLOUDFLARED` | tunnel | path to `cloudflared` |
| `INFLIGHT_SERVER` | uploader | the board's URL |
| `INFLIGHT_UPLOAD_SECRET` | server, uploader | shared secret for `/api/local`; required by the uploader for remote uploads |
| `INFLIGHT_PUSH_MS` | uploader | upload interval (default 10s) |
| `INFLIGHT_REPO_ROOT` | uploader | path to the checkout whose worktrees agents use |
| `INFLIGHT_QUEUE_TASK` | uploader | records task whose `[wait #N] {pr=#M}` lines mark draft PRs as waiting; unset, no draft waits |
| `INFLIGHT_WORKLIST` | uploader | where the worklist is written each cycle (default `~/.local/state/inflight/worklist.json`) |
| `INFLIGHT_EVENTS_DIR` | uploader, dispatchers | folder for run reports (default `~/.cache/inflight/events`) |
| `INFLIGHT_CLOUD_SECRET` | server | bearer key for cloud session events; unset, the cloud route is not opened |
| `INFLIGHT_CLOUD_PORT` | server | port of the cloud route (default 5199, 127.0.0.1 only) |
| `INFLIGHT_CLOUD_URL` | cloud environment | where the cloud hook posts |

### Worklist

Each cycle the uploader also writes `worklist.json`, which nothing uploads: a verdict for every local branch with commits on no origin ref (`in-use`, `in-main`, `stale-copy`, `carried`, `split`, `unique`, `unknown`) and for every open draft PR (`conflict`, `threads`, `waits #N`, `deferred-theme`, `idle`). `unknown` means git or the open PR list could not answer. A branch's `pr` is the number its name carries, else the open PR its newest dispatch named, else the open PR whose head it builds on. Readers treat the file as stale after its `stale_after_ms` (15 minutes). Deferred PRs are listed in `collector/worklist-deferred.json`.

#### Event spool

Dispatchers report work to `~/.local/state/inflight/events.jsonl` (`INFLIGHT_SPOOL`), one JSON line per event: `at`, `event` (`start`, `finish`, `handoff`, `collect`, `stop`), `kind` (`codex`, `llm`, `claude-session`, `subagent`, `workflow`), `id`, and optionally `parent`, `host`, `model`, `effort`, `title`, `pr`, `branch`. Append with `node collector/emit.ts <event> <kind> <id> [--title ...]`, or from Python with `inflight_spool.emit`. The uploader reads new lines each cycle and puts the tasks under `work` in `worklist.json`. A scanned Codex run or Claude session with no `start` event is flagged `unregistered`; a `start` that no scan and no end event confirms after `LOST_GRACE_MS` (10 minutes) is flagged `lost`. Subagents and workflows have no scan, so they are never called lost.

#### Repository and remote features

Set these variables in the environment of the processes listed below. Use the same train repository when building and serving the live board.

| Variable | Where | What |
|---|---|---|
| `INFLIGHT_TRAIN_REPO` | build, server, uploader, tunnel | `owner/repo` for the merge-train and release pipeline, such as `acme/engine`. Leave unset to disable that pipeline. |
| `INFLIGHT_ORGS` | server, uploader | comma-separated GitHub organizations to watch, such as `acme,example-labs`. List the train repository's owner here if it is an organization. |
| `INFLIGHT_DEMO_HOST` | uploader | SSH destination or alias for the Demo host. Configure its identity in SSH. Leave unset to disable the read. |
| `INFLIGHT_TAILNET_SUFFIX` | uploader | DNS suffix for off-machine uploads, such as `.example.ts.net`. Remote uploads also require the upload secret. Leave unset for local uploads only. |
| `INFLIGHT_TRAIN_TASK_KEY` | uploader | dispatcher repository alias for runs without a local checkout. Defaults to the train repository's short name. |
| `INFLIGHT_OWNER_LEDGER` | uploader | optional record ID for the owner decisions reader. |
| `INFLIGHT_HTTPS_HOST` | Caddy | hostname to use with the optional `deploy/Caddyfile`. |

## Run it locally

```bash
pnpm install
pnpm dev            # the live board, reading GitHub and webhooks
pnpm push           # in another terminal: post this Mac's agents and worktrees to it
pnpm collect        # or: write a one-off public/snapshot.json
```

## Dither Kit

`src/components/dither-kit/` is the kit's `gradient`, installed with `pnpm dlx @dither-kit/cli add gradient` (`components.json` and the `@/` alias are what its shadcn-based installer needs; `dither-kit.json` is its lockfile). Local changes: `from="currentColor"` takes the element's CSS colour, so stage colours stay defined once, in `src/index.css`; `crisp` lights every cell at full colour; and the canvas is painted at device resolution with each cell a whole number of device pixels, since a cells-sized canvas stretched to a pill's height draws uneven rows that read as stripes. `dither-kit diff` shows them.

## Demo

`/?demo` loads `public/demo-snapshot.json` instead of the live stream: fictional PRs, agent activity and image builds. To regenerate the examples, run `pnpm demo public/demo-snapshot.json`.

The public demo at [inflight-demo.heygaia.io](https://inflight-demo.heygaia.io) is the same snapshot as a static build: `vercel.json` builds with `VITE_INFLIGHT_DEMO=1`, which makes the demo the default and drops the live stream.
