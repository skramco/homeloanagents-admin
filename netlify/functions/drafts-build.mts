// Every 10 minutes: draft today's daily updates and agent emails for the next slice of active
// loans. The work happens in the app's /api/cron/drafts route; this only triggers it.
export default async () => {
  const base = process.env.URL;
  const secret = process.env.CRON_SECRET;
  if (!base || !secret) {
    console.warn("drafts-build: URL or CRON_SECRET missing");
    return;
  }
  const res = await fetch(`${base}/api/cron/drafts`, { method: "POST", headers: { Authorization: `Bearer ${secret}` } });
  console.log(`drafts-build: ${res.status} ${(await res.text()).slice(0, 300)}`);
};

export const config = { schedule: "*/10 * * * *" };
