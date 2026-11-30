// Every hour: recompute and save every active loan's task checklist (due dates, late hard gates,
// nudges due). The work happens in the app's /api/cron/tasks route; this only triggers it.
export default async () => {
  const base = process.env.URL;
  const secret = process.env.CRON_SECRET;
  if (!base || !secret) {
    console.warn("task-sweep: URL or CRON_SECRET missing");
    return;
  }
  const res = await fetch(`${base}/api/cron/tasks`, { method: "POST", headers: { Authorization: `Bearer ${secret}` } });
  console.log(`task-sweep: ${res.status} ${(await res.text()).slice(0, 300)}`);
};

export const config = { schedule: "7 * * * *" };
