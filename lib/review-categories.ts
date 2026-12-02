/** Why a person rejected a bot's work, as a short list so bot scores can explain themselves. */
export const REJECT_CATEGORIES = ["Wrong facts", "Tone or wording", "Compliance", "Wrong timing", "Shouldn't go at all", "Other"] as const;
export type RejectCategory = (typeof REJECT_CATEGORIES)[number];
