import Link from "next/link";
import type { ReactNode } from "react";
import { ageText } from "@/lib/aging";
import { KIND_LABEL } from "@/lib/decision-labels";
import type { DecisionItem } from "@/lib/decisions";

/**
 * One item waiting on a person: the loan, what is needed, how long it has waited, the owner and the action.
 * `pick` (a checkbox) goes before the loan name; `extra` (more buttons) goes after the action.
 */
export function NowRow({ i, pick, extra }: { i: DecisionItem; pick?: ReactNode; extra?: ReactNode }) {
  const who = (
    <span className="cell-col">
      {i.loanId ? <Link href={`/loans/${i.loanId}`}><strong>{i.loanName}</strong></Link> : <strong>{i.loanName}</strong>}
      <span className="small muted">{KIND_LABEL[i.kind]}</span>
    </span>
  );
  return (
    <div className="now-row">
      {pick ? <span style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>{pick}{who}</span> : who}
      <span className="cell-col">
        <span>
          {i.hardGate ? <span className="gate">Hard gate</span> : null}
          {i.markOnly ? <span className="pill warn" style={{ marginRight: 6 }}>Mark only</span> : null}
          {i.title}
        </span>
        {i.detail ? <span className="small muted">{i.detail}</span> : null}
      </span>
      <span className={i.overSla ? "late-text age-strong" : "muted"}>{i.at ? ageText(i.at) : "new"}</span>
      <span className="small">{i.owner}</span>
      {extra ? (
        <span className="btn-row" style={{ justifySelf: "start", flexWrap: "nowrap" }}>
          <Link href={i.href} className="btn">{i.action}</Link>
          {extra}
        </span>
      ) : (
        <Link href={i.href} className="btn" style={{ justifySelf: "start" }}>{i.action}</Link>
      )}
    </div>
  );
}
