import { Button, Dropdown, Label, Popover, Tooltip } from "@heroui/react";
import { AlertCircleIcon, MinusSignIcon, PlusSignIcon, Globe02Icon, SlidersHorizontalIcon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import type { Key } from "react";
import { groupLabels, type GroupBy, orderLabels, type OrderBy, type NeedYou, type Summary } from "../lib/derive.ts";
import type { Freshness } from "../lib/freshness.ts";
import { getLocale, type Locale, setLocale, t } from "../lib/i18n.ts";
import type { TimeSplit } from "../lib/time-split.ts";
import { BOARD_PIPELINE, TRAIN_REPO, repoId } from "../lib/pipeline.ts";
import { formatClock, formatEta, formatIn } from "../lib/time.ts";
import type { Accuracy, BoardIssue, OwnerDecisions, PrKey, RefreshState, Registry, RegisteredWork, WheelhouseState } from "../model.ts";
import { LiveImages } from "./ImageList.tsx";
import { RefreshButton } from "./RefreshButton.tsx";
import { Hint } from "./Text.tsx";
import { Tip } from "./Tips.tsx";
import { AccuracyChip, FreshnessStamp, OwnerChip, PrList, TimeSplitChip, WheelhouseChip, WorkChip } from "./TopBarStats.tsx";
import "./TopBar.css";

const NEXT_SHOWN = 3;
const TRAIN_ID = repoId(TRAIN_REPO);
/** Each language named in itself, so the switch reads the same whichever is on. */
const LANGUAGE_NAME: Record<Locale, string> = { en: "EN", "zh-CN": "中文" };

const boardIssueText = (i: BoardIssue): string =>
  i.kind === "missing" ? t("topbar.boardMissing") : i.kind === "stale" ? t("topbar.boardStale", { minutes: i.minutes }) : t("topbar.boardUnreadable", { detail: i.detail });

/** One chip of the PRs that wait on a person, with the reasons behind the count. */
function NeedsChip({ needs, label, title, none, lead, hideAtZero = false }: { needs: NeedYou; label: string; title: (n: number) => string; none: string; lead: string; hideAtZero?: boolean }) {
  const { ready, failing, review, held } = needs;
  const n = ready + failing + review + held;
  if (!n && hideAtZero) return null;
  const parts = [held && t("topbar.needs.held", { n: held }), ready && t("topbar.needs.ready", { n: ready }), failing && t("topbar.needs.failing", { n: failing }), review && t("topbar.needs.review", { n: review })].filter(Boolean);
  return (
    <Hint
      className={`tb-block tb-needs${n ? "" : " calm"}`}
      content={<Tip wide title={n ? title(n) : none} lead={lead} list={needs.prs.length ? [<PrList key="prs" prs={needs.prs} />] : undefined} />}
    >
      <AlertCircleIcon size={16} />
      <span className="tb-n num">{n}</span>
      <span className="tb-label">{label}</span>
      {parts.length > 0 && <span className="tb-sub">{parts.join(" · ")}</span>}
    </Hint>
  );
}

interface Props {
  summary: Summary;
  now: number;
  /** This browser's clock, for timing a refresh that is still running. */
  wall: number;
  refresh: RefreshState | null;
  registry: Registry;
  owner: OwnerDecisions | null;
  work: RegisteredWork[] | null;
  wheelhouse: WheelhouseState | null;
  /** Why the Demo host could not be read, when it could not. */
  demoNote: string | null;
  trainPaused: boolean;
  /** Why the merge queue's state file is not in use, when it is not. */
  boardIssue: BoardIssue | null;
  split: TimeSplit;
  accuracy: Accuracy;
  fresh: Freshness;
  group: GroupBy;
  order: OrderBy;
  onGroup: (g: GroupBy) => void;
  onOrder: (o: OrderBy) => void;
  onZoom: (factor: number) => void;
  onNow: () => void;
  onJump: (pr: PrKey) => void;
  /** "all", or the repository id shown alone; `projects` names each choice. */
  project: string;
  projects: Record<string, string>;
  /** The board shows the train repository's PRs, so the train, the Demo and the Owner's ledger have a place in the bar. */
  train: boolean;
  onProject: (p: string) => void;
  onRefresh: () => Promise<void>;
}

function Choice<T extends string>({ label, value, options, onChange, bare = false }: { label: string; value: T; options: Record<T, string>; onChange: (v: T) => void; bare?: boolean }) {
  const menu = (
      <Dropdown>
        <Button size="sm" variant="tertiary">
          {options[value]}
        </Button>
        <Dropdown.Popover placement="bottom end">
          <Dropdown.Menu
            aria-label={label}
            selectionMode="single"
            selectedKeys={new Set([value])}
            onAction={(key: Key) => onChange(String(key) as T)}
          >
            {(Object.keys(options) as T[]).map((k) => (
              <Dropdown.Item key={k} id={k} textValue={options[k]}>
                {options[k]}
                <Dropdown.ItemIndicator />
              </Dropdown.Item>
            ))}
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
  );
  if (bare) return menu;
  return (
    <div className="display-row">
      <Label>{label}</Label>
      {menu}
    </div>
  );
}

export function TopBar({ summary, now, wall, refresh, registry, owner, work, wheelhouse, demoNote, trainPaused, boardIssue, split, accuracy, fresh, group, order, onGroup, onOrder, onZoom, onNow, onJump, project, projects, onProject, train, onRefresh }: Props) {
  return (
    <header className="topbar">
      {train && <NeedsChip needs={summary.needYou} label={t("topbar.coordinator")} title={(n) => t("topbar.coordinatorTitle", { n })} none={t("topbar.coordinatorNone")} lead={t("topbar.coordinatorLead")} />}
      {project !== TRAIN_ID && (
        <NeedsChip
          needs={summary.otherNeedYou}
          label={train ? t("topbar.otherNeeds") : t("topbar.needs")}
          title={(n) => (train ? t("topbar.otherNeedsTitle", { n }) : t("topbar.needsTitle", { n }))}
          none={train ? t("topbar.otherNeedsNone") : t("topbar.needsNone")}
          lead={t("topbar.personLead")}
          hideAtZero={train}
        />
      )}

      {/* Without a deploy after merge nothing is ever on its way live; only the checks estimates' score is left. */}
      {train && <OwnerChip owner={owner} />}
      <WorkChip work={work} />
      <WheelhouseChip wheelhouse={wheelhouse} />

      {train && boardIssue && (
        <Hint className="tb-block tb-needs" content={<Tip title={t("topbar.boardUnavailable")} lead={t("topbar.boardUnavailableLead")} />}>
          <AlertCircleIcon size={16} />
          <span className="tb-label">{boardIssueText(boardIssue)}</span>
        </Hint>
      )}

      {train && trainPaused && (
        <Hint className="tb-block tb-needs" content={<Tip title={t("status.queuePaused")} lead={t("topbar.pausedLead")} />}>
          <AlertCircleIcon size={16} />
          <span className="tb-label">{t("status.queuePaused")}</span>
        </Hint>
      )}

      <div className="tb-block tb-next">
        <Globe02Icon size={16} />
        <span className="tb-label">{t(BOARD_PIPELINE.deployAfterMerge ? "topbar.nextLive" : "topbar.nextMerge")}</span>
        <AccuracyChip accuracy={accuracy} />
          {summary.next.length === 0 && <span className="tb-sub">{t("topbar.nothingNext")}</span>}
        {summary.next.slice(0, NEXT_SHOWN).map((n) => (
          <Tooltip key={n.pr} delay={200} closeDelay={0}>
            <Button size="sm" variant="ghost" className="tb-next-item" onPress={() => onJump(n.pr)}>
              <span className="num">{n.ref}</span>
              <span className="num tb-at">{formatIn(n.at, now)}</span>
            </Button>
            <Tooltip.Content placement="bottom" className="max-w-xl break-normal text-sm">
              <Tip title={n.title} state={n.stage} facts={[[t(BOARD_PIPELINE.deployAfterMerge ? "topbar.live" : "topbar.merge"), formatEta(n.at, now)]]} hint={t("topbar.jumpHint")} />
            </Tooltip.Content>
          </Tooltip>
        ))}
      </div>

      <Hint
        className="tb-block tb-landed"
        content={
          <Tip
            wide
            title={t("topbar.landedTitle", { n: summary.landed })}
            lead={t(BOARD_PIPELINE.deployAfterMerge ? "topbar.landedLead.deploy" : train ? "topbar.landedLead.train" : "topbar.landedLead.plain")}
            list={[<PrList key="prs" prs={summary.landedPrs} />]}
            sections={!train ? undefined : [
              registry.live.length
                ? { title: t(BOARD_PIPELINE.deployAfterMerge ? "topbar.productionRuns" : "topbar.demoRuns"), body: <LiveImages live={registry.live} /> }
                : { title: "Demo", body: <div className="tip-dim">{demoNote ?? t("topbar.notRead")}</div> },
            ]}
          />
        }
      >
        <span className="tb-n num">{summary.landed}</span>
        <span className="tb-label">{t("topbar.landed")}</span>
        {summary.lastDeploy && <span className="tb-sub num">{t("summary.lastDeploy", { at: formatClock(summary.lastDeploy) })}</span>}
      </Hint>

      <TimeSplitChip split={split} train={train} />

      <div className="tb-controls">
        <Choice label={t("topbar.project")} value={project} options={projects} onChange={onProject} bare />
        <Popover>
          <Button size="sm" variant="tertiary">
            <SlidersHorizontalIcon size={15} />
            <span className="tb-btn-text">{t("topbar.display")}</span>
          </Button>
          <Popover.Content placement="bottom end" className="display-pop">
            <Popover.Dialog>
              <Choice label={t("topbar.grouping")} value={group} options={groupLabels()} onChange={onGroup} />
              <Choice label={t("topbar.ordering")} value={order} options={orderLabels()} onChange={onOrder} />
              <Choice label={t("topbar.language")} value={getLocale()} options={LANGUAGE_NAME} onChange={setLocale} />
            </Popover.Dialog>
          </Popover.Content>
        </Popover>
        <Button size="sm" variant="tertiary" isIconOnly aria-label={t("topbar.zoomOut")} onPress={() => onZoom(1 / 1.4)}>
          <MinusSignIcon size={15} />
        </Button>
        <Button size="sm" variant="tertiary" isIconOnly aria-label={t("topbar.zoomIn")} onPress={() => onZoom(1.4)}>
          <PlusSignIcon size={15} />
        </Button>
        <Button size="sm" variant="tertiary" onPress={onNow}>
          {t("topbar.now")}
        </Button>
        <RefreshButton refresh={refresh} wall={wall} onRefresh={onRefresh} />
        <FreshnessStamp fresh={fresh} now={now} />
      </div>
    </header>
  );
}
