import { appGaps } from "@/lib/app-gaps";
import { readSecureToken } from "@/lib/secure-link";
import { liveLoan } from "@/lib/welcome-run";
import { SecureForm } from "@/components/SecureForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Finish your application | HomeLoanAgents", robots: { index: false, follow: false }, referrer: "no-referrer" };

/** Public page the secure-link email opens: asks only for the sensitive items Vesta is missing. */
export default async function SecurePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const who = readSecureToken(token);
  let first: string | null = null;
  let gaps: string[] = [];
  let problem: string | null = who ? null : "This link has expired or isn't valid. Reply to our email and we'll send you a new one.";
  if (who) {
    try {
      const vLoan = await liveLoan(who.env, who.vestaId);
      const b = Array.isArray(vLoan.borrowers) ? (vLoan.borrowers as Record<string, unknown>[])[0] : undefined;
      first = typeof b?.firstName === "string" ? b.firstName : null;
      gaps = appGaps(vLoan);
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
        ) : !gaps.length ? (
          <>
            <h1 style={{ fontSize: 22, margin: 0 }}>Thanks{first ? `, ${first}` : ""}. Your application has what we need.</h1>
            <p className="muted">Nothing else to fill in here. Questions? Reply to any of our emails or call (417) 524-3687.</p>
          </>
        ) : (
          <>
            <h1 style={{ fontSize: 22, margin: 0 }}>Hi{first ? ` ${first}` : ""}, two quick items to finish your application</h1>
            <p className="muted" style={{ margin: 0 }}>
              What you enter here goes straight into your secure loan file. We don&apos;t keep a copy in email, and this page never shows it back.
            </p>
            <SecureForm token={token} gaps={gaps} />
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
