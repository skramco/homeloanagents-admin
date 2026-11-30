/**
 * Which admin users can sign off for each human role in the task map. The underwriter and the
 * notary or settlement agent are outside people: an admin user records their sign-off and
 * names who gave it.
 */

import type { Role } from "../types";

export const ROLE_PEOPLE: Record<string, Role[]> = {
  mlo: ["Mark"],
  processor: ["Processor 1", "Processor 2"],
  underwriter: ["Mark", "Processor 2"],
  closer: ["Processor 2", "Processor 1"],
  funder: ["Processor 2", "Mark", "Lorinn"],
  compliance: ["Lorinn", "Mark"],
  notary_or_settlement_agent: ["Processor 2", "Processor 1"],
};

/** Roles whose sign-off is given by someone outside the admin, so the signer's name is required. */
export const OUTSIDE_ROLES = new Set(["underwriter", "notary_or_settlement_agent"]);

/** People who can approve marking a regulatory task not applicable. */
export const NA_APPROVERS: Role[] = ["Mark", "Lorinn"];

export const rolesFor = (person: string) => Object.entries(ROLE_PEOPLE).filter(([, ppl]) => (ppl as string[]).includes(person)).map(([r]) => r);
