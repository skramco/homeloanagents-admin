import { cookies } from "next/headers";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";
import { loadLoans } from "@/lib/data";
import { loadLoanContexts } from "@/lib/drafts";
import { currentVestaEnv } from "@/lib/vesta/config";
import { isNewApplication, welcomeVideo } from "@/lib/welcome";
import { loadWelcome } from "@/lib/welcome-state";
import { rowFor, sentStates } from "@/lib/welcome-run";
import { WelcomeBoard } from "@/components/WelcomeBoard";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** The new-application welcome sequence, one card per loan still in Origination. */
export default async function WelcomePage() {
  const session = await verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value);
  const env = await currentVestaEnv();
  const { loans } = await loadLoans();
  const { contexts, errors } = await loadLoanContexts(loans);
  const fresh = contexts.filter((c) => isNewApplication(c.loan, c.vLoan));
  const ids = fresh.map((c) => c.loan.id.replace(/^v-/, ""));
  const [states, sent] = await Promise.all([loadWelcome(env, ids), sentStates(fresh.map((c) => c.loan.id))]);
  const rows = fresh.map((c) => rowFor(c.loan, c.vLoan, states.get(c.loan.id.replace(/^v-/, "").toLowerCase()) ?? {}, sent));
  return (
    <div className="stack" style={{ gap: 20 }}>
      <header className="page-head">
        <h1>New applications</h1>
        <span className="muted">
          The welcome sequence for every loan still in Origination: 1. welcome email with the video, 2. details email for what pricing needs, 3. pricing
          (lowest payment near par), 4. apply the program and pull closing costs, 5. summary email to the borrower with the LO copied. Emails wait in the
          Inbox for a person&apos;s OK; Vesta changes run only when you click them here.
        </span>
      </header>
      {welcomeVideo() ? null : <div className="banner warn">No welcome video yet. Upload it to Mux and set WELCOME_VIDEO_MUX_PLAYBACK_ID in Netlify (or WELCOME_VIDEO_URL for another host).</div>}
      {errors.length ? <div className="banner warn">{errors.join(" · ")}</div> : null}
      <WelcomeBoard rows={rows} isMark={session?.name === "Mark"} env={env} />
    </div>
  );
}
