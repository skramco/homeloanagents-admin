import { cookies } from "next/headers";
import { SESSION_COOKIE, verifySessionValue } from "@/lib/session";
import { VESTA_PROD_ROLES } from "@/lib/vesta/config";
import { viewSettingsStatus } from "@/lib/vesta/view-settings";
import { ViewSettingsForm } from "@/components/ViewSettingsForm";
import Link from "next/link";

export const dynamic = "force-dynamic";

/** Which Vesta pipeline view the admin watches, and which environment the background jobs use. */
export default async function SettingsPage() {
  const session = await verifySessionValue((await cookies()).get(SESSION_COOKIE)?.value);
  const canEdit = VESTA_PROD_ROLES.includes(session?.name ?? "");
  const status = await viewSettingsStatus();
  return (
    <div className="stack" style={{ gap: 20 }}>
      <header className="page-head">
        <h1>Settings</h1>
        <span className="muted">
          Which Vesta pipeline view the admin watches. Every page, the loan list sync, the draft builder, the task sweep and the morning digest read
          loans from this view. A saved view wins over the Netlify variable; clear it to fall back. Changes reach every job within about a minute.
        </span>
      </header>
      {status.error ? <div className="banner warn">Saved settings couldn&apos;t be read ({status.error}). Using the Netlify variables.</div> : null}
      <ViewSettingsForm status={status} canEdit={canEdit} />
      <section className="card" style={{ gap: 8 }}>
        <h2>More settings</h2>
        <Link href="/settings/bots">Bots: switch them on and set the Vesta user each one acts as</Link>
        <Link href="/settings/tasks">Task map: business-day calendar, stage targets and every task</Link>
      </section>
    </div>
  );
}
