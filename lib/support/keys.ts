/** Last 10 digits, so +1 (555) 010-2244 and 5550102244 match. */
export const phoneKey = (v: unknown) => {
  const d = String(v ?? "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : null;
};
export const emailKey = (v: unknown) => {
  const s = String(v ?? "").trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+$/.test(s) ? s : null;
};
