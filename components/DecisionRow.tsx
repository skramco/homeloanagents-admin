import Link from "next/link";
import { ageText } from "@/lib/aging";
import { KIND_LABEL, type DecisionItem } from "@/lib/decisions";

/** One item waiting on a person: the loan, what is needed, how long it has waited, the owner and the action. */
export function NowRow({ i }: { i: DecisionItem }) {
  return (
    <div className="now-row">
      <span className="cell-col">
        {i.loanId ? <Link href={`/loans/${i.loanId}`}><strong>{i.loanName}</strong></Link> : <strong>{i.loanName}</strong>}
        <span className="small muted">{KIND_LABEL[i.kind]}</span>
      </span>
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
      <Link href={i.href} className="btn" style={{ justifySelf: "start" }}>{i.action}</Link>
    </div>
  );
}
