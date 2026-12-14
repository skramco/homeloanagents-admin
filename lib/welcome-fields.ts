/** The details the welcome sequence asks borrowers for. Safe to import in the browser. */

export const CITIZENSHIP = [
  ["USCitizen", "U.S. citizen"],
  ["PermanentResidentAlien", "Permanent resident (green card)"],
  ["NonPermanentResidentAlien", "Non-permanent resident (work visa)"],
] as const;

export const OCCUPANCY = [
  ["PrimaryResidence", "My main home"],
  ["SecondHome", "A second home"],
  ["Investment", "An investment property"],
] as const;

/** Credit score ranges; pricing uses the middle of the range. */
export const CREDIT = [
  [780, "780 or higher"],
  [750, "740 to 779"],
  [730, "720 to 739"],
  [710, "700 to 719"],
  [690, "680 to 699"],
  [670, "660 to 679"],
  [650, "640 to 659"],
  [630, "620 to 639"],
  [600, "Below 620"],
] as const;

export type FieldId = "citizenship" | "occupancy" | "creditScore" | "monthlyIncome" | "monthlyDebts" | "military" | "phone";

export type Answers = Partial<{
  citizenship: string;
  occupancy: string;
  creditScore: number;
  monthlyIncome: number;
  monthlyDebts: number;
  military: boolean;
  phone: string;
}>;

export const FIELD_LABEL: Record<FieldId, string> = {
  citizenship: "Citizenship",
  occupancy: "How you'll use the home",
  creditScore: "Your estimated credit score",
  monthlyIncome: "Monthly income before taxes",
  monthlyDebts: "Monthly debt payments",
  military: "Military service",
  phone: "Best phone number",
};


/** Programs with eligibility the bot can't check (income limits, profession): a person confirms these. */
export const isSpecialProgram = (name: string) => /homeready|home possible|medical professional|first ?time|affordable|dpa|bond/i.test(name);
