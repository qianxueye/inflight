import type { Row } from "../lib/derive.ts";
import { leadSession, TOOL_NAME, workingOn } from "../lib/tools.ts";
import "./RowLabel.css";

interface Props {
  row: Row;
  selected: boolean;
}

export function RowLabel({ row, selected }: Props) {
  const { pr, status, sessions, stackDepth } = row;
  const lead = leadSession(sessions, pr.branch);
  const others = sessions.length - 1;
  const live = sessions.some((s) => workingOn(s, pr.branch));
  return (
    <div
      className={`row-label${selected ? " selected" : ""} state-${pr.state}`}
      style={{ paddingLeft: 20 + stackDepth * 18 }}
    >
      {stackDepth > 0 && <span className="stack-elbow" style={{ left: 8 + stackDepth * 18 }} />}
      <span className="line1">
        <span className={`dot tone-${status.tone}`} />
        <span className="title">{pr.title}</span>
        <span className={`status num tone-${status.tone}`}>{status.text}</span>
      </span>
      <span className="line2">
        <span className="mono pr-number">#{pr.number}</span>
        {lead ? (
          <>
            <span className={`who${live ? " live" : ""}`}>
              {TOOL_NAME[lead.tool]} · {lead.folder}
            </span>
            <span className="session-title">{lead.title}</span>
            {others > 0 && <span className="more">+{others}</span>}
          </>
        ) : (
          <span className="who none">no local agent</span>
        )}
        {pr.stackParent !== null && stackDepth === 0 && <span className="stack-ref">on #{pr.stackParent}</span>}
      </span>
    </div>
  );
}
