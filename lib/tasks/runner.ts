/**
 * The bot runner: turns each loan's checklist into the messages its bots would send today.
 *
 * A bot does work only when it's switched on (Settings, Bots) and not set to "off". Every message is
 * a draft that a person approves in the Inbox. Grok rewrites a draft only when a person asks
 * ("Write with Grok"), never on a page load. When a draft is sent, its tasks count as nudged.
 *
 * Borrower follow-ups ride in the borrower's one daily update (at most 3 asks). Real estate
 * agents get at most one email per agent per loan per day, with every ask due for them.
 * State tasks and other third parties (spouse, donor, landlord) stay with a person for now:
 * state tasks are internal until compliance reviews them, and Vesta has no address for the rest.
 */

import type { Checklist, ComputedTask, TaskSettings } from "./engine";
import type { BotSettings } from "./store";

export type BotMap = Map<string, Pick<BotSettings, "enabled" | "autonomy">>;

/** A bot works only when it's switched on and its autonomy isn't "off". */
export const botOn = (bots: BotMap, id: string) => {
  const b = bots.get(id);
  return Boolean(b?.enabled && b.autonomy !== "off");
};

export type Ask = { id: string; text: string };

const fmtDay = (iso: string | null | undefined) => {
  if (!iso) return null;
  const d = new Date(`${iso.slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(d);
};

/** Borrower asks due now from switched-on bots: at most 3, late and hard gates first. */
export function borrowerAsks(c: Checklist, bots: BotMap): Ask[] {
  return c.tasks
    .filter((x) => x.nudge?.ask && x.nudge.dueNow && botOn(bots, x.t.owner_bot))
    .sort(urgency)
    .filter((x, i, all) => all.findIndex((y) => y.nudge!.ask === x.nudge!.ask) === i)
    .slice(0, 3)
    .map((x) => ({ id: x.t.id, text: x.nudge!.ask! }));
}

function urgency(a: ComputedTask, b: ComputedTask) {
  return Number(b.late) - Number(a.late) || Number(b.t.hard_gate) - Number(a.t.hard_gate) || (a.dueDate ?? "9").localeCompare(b.dueDate ?? "9");
}

// ── real estate agents ──

export type AgentSide = "buyer" | "listing";

/** What each agent task asks for, and which agent it goes to. Baseline (non-state) tasks only. */
export const AGENT_ASK: Record<string, { to: AgentSide[]; text: (c: Checklist) => string }> = {
  "SU-10": { to: ["buyer"], text: () => "The fully executed purchase contract, with all addenda and counteroffers." },
  "SU-12": { to: ["buyer"], text: () => "Contact details for the listing agent, escrow and title." },
  "CN-06": { to: ["buyer", "listing"], text: () => "The signed amendment for the latest contract change (price, closing date or repair credits)." },
  "CT-15": {
    to: ["buyer", "listing"],
    text: (c) => {
      const d = fmtDay(c.facts.dates.closing_date);
      return d
        ? `Please confirm the closing date in the contract matches the date we're working toward, ${d}. If it doesn't, let us know so the amendment can be signed in time.`
        : "Please confirm the closing date in the contract, so we can line up the closing.";
    },
  },
};

export type AgentContact = { side: AgentSide; name: string | null; firstName: string | null; email: string | null };

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** The buyer's and listing agent from the Vesta loan's file contacts (the primary one when marked). */
export function agentContacts(vLoan: Json): Record<AgentSide, AgentContact | null> {
  const primary = isObj(vLoan.primaryContacts) ? vLoan.primaryContacts : {};
  const pick = (list: unknown, primaryId: unknown, side: AgentSide): AgentContact | null => {
    const all = Array.isArray(list) ? list.filter(isObj) : [];
    const c = all.find((x) => primaryId && x.id === primaryId) ?? all.find((x) => s(x.emailAddress)) ?? all[0];
    if (!c) return null;
    const first = s(c.firstName);
    const name = s(c.fullName) ?? ([first, s(c.lastName)].filter(Boolean).join(" ") || s(c.companyName));
    return { side, name, firstName: first, email: s(c.emailAddress) };
  };
  return {
    buyer: pick(vLoan.buyerRealEstateAgents, primary.buyerRealEstateAgent, "buyer"),
    listing: pick(vLoan.sellerRealEstateAgents, primary.sellerRealEstateAgent, "listing"),
  };
}

/** Agent asks due now from switched-on bots, grouped by agent. Stops after the follow-up limit. */
export function agentAsks(c: Checklist, bots: BotMap, settings: Pick<TaskSettings, "maxNudges">): Record<AgentSide, Ask[]> {
  const out: Record<AgentSide, Ask[]> = { buyer: [], listing: [] };
  const due = c.tasks
    .filter((x) => AGENT_ASK[x.t.id] && x.t.states === "ALL" && x.status === "waiting_on_third_party")
    .filter((x) => x.nudge?.dueNow && x.nudge.count < settings.maxNudges && botOn(bots, x.t.owner_bot))
    .sort(urgency);
  for (const x of due) for (const side of AGENT_ASK[x.t.id].to) out[side].push({ id: x.t.id, text: AGENT_ASK[x.t.id].text(c) });
  return out;
}

export type AgentMessage = { side: AgentSide; to: string | null; subject: string; body: string; taskIds: string[]; problem: string | null };

/** One email per agent with every ask due for them, or nothing when no ask is due. */
export function agentMessages(c: Checklist, vLoan: Json, borrowerName: string, bots: BotMap, settings: Pick<TaskSettings, "maxNudges">): AgentMessage[] {
  const asks = agentAsks(c, bots, settings);
  const contacts = agentContacts(vLoan);
  const out: AgentMessage[] = [];
  for (const side of ["buyer", "listing"] as AgentSide[]) {
    const list = asks[side].slice(0, 3);
    if (!list.length) continue;
    const who = contacts[side];
    const role = side === "buyer" ? "buyer's agent" : "listing agent";
    const body =
      `Hi ${who?.firstName ?? "there"},\n\n` +
      `We're the lender on ${borrowerName}'s purchase, and you're listed as the ${role}. To keep the loan on track, could you help with ${list.length === 1 ? "this" : "these"}:\n\n` +
      list.map((a) => `- ${a.text}`).join("\n") +
      `\n\nYou can reply to this email with anything you send. Thank you for your help.\n\nThe HomeLoanAgents team`;
    out.push({
      side,
      to: who?.email ?? null,
      subject: `${borrowerName}'s purchase: what we need`,
      body,
      taskIds: list.map((a) => a.id),
      problem: who?.email ? null : `No ${role} email in Vesta. Add the ${role} under file contacts in Vesta.`,
    });
  }
  return out;
}
