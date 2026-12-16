// Every 5 minutes: look for new applications (one Vesta call) and draft their welcome emails
// right away. The work happens in the app's /api/cron/new-apps route; this only triggers it.
export default async () => {
  const base = process.env.URL;
  const secret = process.env.CRON_SECRET;
  if (!base || !secret) {
    console.warn("new-apps: URL or CRON_SECRET missing");
    return;
  }
  const res = await fetch(`${base}/api/cron/new-apps`, { method: "POST", headers: { Authorization: `Bearer ${secret}` } });
  console.log(`new-apps: ${res.status} ${(await res.text()).slice(0, 300)}`);
};

export const config = { schedule: "*/5 * * * *" };
