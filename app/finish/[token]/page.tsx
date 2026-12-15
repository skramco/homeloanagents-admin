import { readToken, loadWelcome, missingFields } from "@/lib/welcome-state";
import { liveLoan } from "@/lib/welcome-run";
import { FinishForm } from "@/components/FinishForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "A few details | HomeLoanAgents", robots: { index: false, follow: false } };

/** Public page the details email links to: asks the borrower only what pricing still needs. */
export default async function FinishPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const who = readToken(token);
  let first: string | null = null;
  let missing: string[] = [];
  let done = false;
  let problem: string | null = who ? null : "This link has expired or isn't valid. Reply to our email and we'll send you a new one.";
  if (who) {
    try {
      const [vLoan, states] = await Promise.all([liveLoan(who.env, who.vestaId), loadWelcome(who.env, [who.vestaId])]);
      const b = Array.isArray(vLoan.borrowers) ? (vLoan.borrowers as Record<string, unknown>[])[0] : undefined;
      first = typeof b?.firstName === "string" ? b.firstName : null;
      const state = states.get(who.vestaId);
      missing = missingFields(vLoan);
      done = Boolean(state?.answeredAt) || missing.length === 0;
    } catch {
      problem = "We couldn't open your application just now. Please try again in a few minutes.";
    }
  }
  return (
    <main style={{ minHeight: "100vh", background: "var(--paper, #FBF9F4)", display: "flex", justifyContent: "center", padding: "32px 16px" }}>
      <div className="card" style={{ maxWidth: 560, width: "100%", gap: 16, padding: 28 }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="https://homeloanagents.com/brand/homeloanagents-wordmark-color.svg" alt="HomeLoanAgents" width={200} height={32} />
        {problem ? (
          <p>{problem}</p>
        ) : done ? (
          <>
            <h1 style={{ fontSize: 22, margin: 0 }}>Thanks{first ? `, ${first}` : ""}. We have what we need.</h1>
            <p className="muted">We&apos;re finding the program with the lowest payment for you, and we&apos;ll email you what we find. Questions? Reply to any of our emails or call (417) 524-3687.</p>
          </>
        ) : (
          <>
            <h1 style={{ fontSize: 22, margin: 0 }}>Hi{first ? ` ${first}` : ""}, a few quick details</h1>
            <p className="muted" style={{ margin: 0 }}>
              These help us find the loan program with the lowest payment for you. It takes about two minutes. We don&apos;t pull your credit for this.
            </p>
            <FinishForm token={token} fields={missing} />
          </>
        )}
        <p className="small muted" style={{ margin: 0 }}>
          United Fidelity Funding Corp. d/b/a HomeLoanAgents, NMLS #34381. Equal Housing Lender.{" "}
          <a href="https://homeloanagents.com/privacy">Privacy Notice</a>
        </p>
      </div>
    </main>
  );
}
