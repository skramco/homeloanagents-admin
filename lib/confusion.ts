/**
 * Spots borrower replies that suggest our message confused them, so a person can see which
 * message types cause follow-up questions. Plain rules, no AI: it runs on every page load.
 */

const PATTERNS: [RegExp, string][] = [
  [/\b(confus(ed|ing)|not sure what|don'?t understand|do not understand|what does (this|that) mean|what do you mean|unclear)\b/i, "Confused"],
  [/\b(already (sent|uploaded|gave|provided|submitted)|sent (it|that|this) (already|last week|yesterday)|i (did|have) (sent|uploaded))\b/i, "Says it was already sent"],
  [/\b(which (document|doc|form|one)|what (document|doc|form)s? (do|should)|where do i (upload|send))\b/i, "Asked which document"],
  [/\b(wrong (person|loan|name|address)|not my loan|this isn'?t me)\b/i, "Wrong person or loan"],
  [/\b(stop (emailing|texting)|too many (emails|messages|texts))\b/i, "Too many messages"],
];

export function confusionOf(text: string | null | undefined): string | null {
  if (!text) return null;
  for (const [re, label] of PATTERNS) if (re.test(text)) return label;
  return null;
}
