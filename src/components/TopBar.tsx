import { Button, Dropdown, Label, Popover, Tooltip } from "@heroui/react";
import { AlertCircleIcon, MinusSignIcon, PlusSignIcon, Globe02Icon, SlidersHorizontalIcon } from "@theexperiencecompany/gaia-icons/solid-rounded";
import type { Key } from "react";
import { GROUP_LABEL, type GroupBy, ORDER_LABEL, type OrderBy, type NeedYou, type Summary } from "../lib/derive.ts";
import type { Freshness } from "../lib/freshness.ts";
import type { TimeSplit } from "../lib/time-split.ts";
import { BOARD_PIPELINE, TRAIN_REPO, repoId } from "../lib/pipeline.ts";
import { formatClock, formatEta, formatIn } from "../lib/time.ts";
import type { Accuracy, BoardIssue, OwnerDecisions, PrKey, RefreshState, Registry, WheelhouseState } from "../model.ts";
import { LiveImages } from "./ImageList.tsx";
import { RefreshButton } from "./RefreshButton.tsx";
import { Hint } from "./Text.tsx";
import { Tip } from "./Tips.tsx";
import { AccuracyChip, FreshnessStamp, OwnerChip, PrList, TimeSplitChip, WheelhouseChip } from "./TopBarStats.tsx";
import "./TopBar.css";

const NEXT_SHOWN = 3;
const TRAIN_ID = repoId(TRAIN_REPO);
const COORDINATOR_LEAD = "协调者要处理的 PR：未进合并队列的、失败且没有 Agent 在修复的，或有未解决评审讨论的。";
const PERSON_LEAD = "只有人能推动的 PR：检查通过但不在 GitHub 合并队列中、失败且没有 Agent 在修复，或有未解决的评审讨论。";

const boardIssueText = (i: BoardIssue): string =>
  i.kind === "missing" ? "合并队列状态文件缺失" : i.kind === "stale" ? `合并队列状态已 ${i.minutes} 分钟未更新` : `无法读取合并队列状态文件：${i.detail}`;

/** One chip of the PRs that wait on a person, with the reasons behind the count. */
function NeedsChip({ needs, label, title, none, lead, hideAtZero = false }: { needs: NeedYou; label: string; title: (n: number) => string; none: string; lead: string; hideAtZero?: boolean }) {
  const { ready, failing, review, held } = needs;
  const n = ready + failing + review + held;
  if (!n && hideAtZero) return null;
  const parts = [held && `${held} 个未进合并队列`, ready && `${ready} 个待入队`, failing && `${failing} 个失败无 Agent 修复`, review && `${review} 个评审中`].filter(Boolean);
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

export function TopBar({ summary, now, wall, refresh, registry, owner, wheelhouse, demoNote, trainPaused, boardIssue, split, accuracy, fresh, group, order, onGroup, onOrder, onZoom, onNow, onJump, project, projects, onProject, train, onRefresh }: Props) {
  return (
    <header className="topbar">
      {train && <NeedsChip needs={summary.needYou} label="协调者处理" title={(n) => `${n} 个 PR 待协调者处理`} none="没有待协调者处理的 PR" lead={COORDINATOR_LEAD} />}
      {project !== TRAIN_ID && (
        <NeedsChip
          needs={summary.otherNeedYou}
          label={train ? "其他项目待处理" : "待处理"}
          title={(n) => (train ? `${n} 个其他项目的 PR 待处理` : `${n} 个 PR 待处理`)}
          none={train ? "其他项目没有待处理的 PR" : "没有待处理的 PR"}
          lead={PERSON_LEAD}
          hideAtZero={train}
        />
      )}

      {/* Without a deploy after merge nothing is ever on its way live; only the checks estimates' score is left. */}
      {train && <OwnerChip owner={owner} />}
      <WheelhouseChip wheelhouse={wheelhouse} />

      {train && boardIssue && (
        <Hint className="tb-block tb-needs" content={<Tip title="合并队列状态不可用" lead="读不到合并队列的状态文件时，各 PR 只按已有记录显示，评审结果和合并队列取消的运行不会标出。" />}>
          <AlertCircleIcon size={16} />
          <span className="tb-label">{boardIssueText(boardIssue)}</span>
        </Hint>
      )}

      {train && trainPaused && (
        <Hint className="tb-block tb-needs" content={<Tip title="合并队列已暂停" lead="合并队列目录里有 PAUSED 文件：暂停期间不开新批次，排队的 PR 不会合并。" />}>
          <AlertCircleIcon size={16} />
          <span className="tb-label">合并队列已暂停</span>
        </Hint>
      )}

      <div className="tb-block tb-next">
        <Globe02Icon size={16} />
        <span className="tb-label">{BOARD_PIPELINE.deployAfterMerge ? "下次上线" : "下次合并"}</span>
        <AccuracyChip accuracy={accuracy} />
          {summary.next.length === 0 && <span className="tb-sub">暂无</span>}
        {summary.next.slice(0, NEXT_SHOWN).map((n) => (
          <Tooltip key={n.pr} delay={200} closeDelay={0}>
            <Button size="sm" variant="ghost" className="tb-next-item" onPress={() => onJump(n.pr)}>
              <span className="num">{n.ref}</span>
              <span className="num tb-at">{formatIn(n.at, now)}</span>
            </Button>
            <Tooltip.Content placement="bottom" className="max-w-xl break-normal text-sm">
              <Tip title={n.title} state={n.stage} facts={[[BOARD_PIPELINE.deployAfterMerge ? "上线" : "合并", formatEta(n.at, now)]]} hint="点击跳到这一行" />
            </Tooltip.Content>
          </Tooltip>
        ))}
      </div>

      <Hint
        className="tb-block tb-landed"
        content={
          <Tip
            wide
            title={`已合并 ${summary.landed} 个`}
            lead={
              BOARD_PIPELINE.deployAfterMerge
                ? "时间窗口内合并的 PR，最新的在前：已上线，或标明无需部署。"
                : train
                  ? "时间窗口内合并的 PR，最新的在前：已在 Demo、已发布但 Demo 还没运行，或尚未包含在任何版本中。"
                  : "时间窗口内合并的 PR，最新的在前。"
            }
            list={[<PrList key="prs" prs={summary.landedPrs} />]}
            sections={!train ? undefined : [
              registry.live.length
                ? { title: BOARD_PIPELINE.deployAfterMerge ? "生产环境当前运行" : "Demo 当前运行", body: <LiveImages live={registry.live} /> }
                : { title: "Demo", body: <div className="tip-dim">{demoNote ?? "还没有读取"}</div> },
            ]}
          />
        }
      >
        <span className="tb-n num">{summary.landed}</span>
        <span className="tb-label">已合并</span>
        {summary.lastDeploy && <span className="tb-sub num">最近部署 {formatClock(summary.lastDeploy)}</span>}
      </Hint>

      <TimeSplitChip split={split} train={train} />

      <div className="tb-controls">
        <Choice label="项目" value={project} options={projects} onChange={onProject} bare />
        <Popover>
          <Button size="sm" variant="tertiary">
            <SlidersHorizontalIcon size={15} />
            显示
          </Button>
          <Popover.Content placement="bottom end" className="display-pop">
            <Popover.Dialog>
              <Choice label="分组" value={group} options={GROUP_LABEL} onChange={onGroup} />
              <Choice label="排序" value={order} options={ORDER_LABEL} onChange={onOrder} />
            </Popover.Dialog>
          </Popover.Content>
        </Popover>
        <Button size="sm" variant="tertiary" isIconOnly aria-label="缩小" onPress={() => onZoom(1 / 1.4)}>
          <MinusSignIcon size={15} />
        </Button>
        <Button size="sm" variant="tertiary" isIconOnly aria-label="放大" onPress={() => onZoom(1.4)}>
          <PlusSignIcon size={15} />
        </Button>
        <Button size="sm" variant="tertiary" onPress={onNow}>
          现在
        </Button>
        <RefreshButton refresh={refresh} wall={wall} onRefresh={onRefresh} />
        <FreshnessStamp fresh={fresh} now={now} />
      </div>
    </header>
  );
}
