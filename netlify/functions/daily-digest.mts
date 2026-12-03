// 7 AM Pacific staff digest. Runs at 14:00 and 15:00 UTC so it hits 7 AM in both PDT and PST;
// the app's /api/cron/digest route sends only in the 7 o'clock hour, once a day. The cookie
// points the app's pipeline load at the same Vesta environment the other crons use.
export default async () => {
  const base = process.env.URL;
  const secret = process.env.CRON_SECRET;
  if (!base || !secret) {
    console.warn("daily-digest: URL or CRON_SECRET missing");
    return;
  }
  const env = process.env.VESTA_WEBHOOK_ENV === "prod" ? "prod" : "beta";
  const res = await fetch(`${base}/api/cron/digest`, { method: "POST", headers: { Authorization: `Bearer ${secret}`, Cookie: `hla_vesta_env=${env}` } });
  console.log(`daily-digest: ${res.status} ${(await res.text()).slice(0, 300)}`);
};

export const config = { schedule: "0 14,15 * * *" };
