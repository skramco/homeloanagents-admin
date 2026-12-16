import test from "node:test";
import assert from "node:assert/strict";
import { pickBest, summarize, quoteRequest, type Quote } from "../lib/pricing";
import { detailsToken, readToken, missingFields, estimateDti, pricingLeadSource, HLA_LEAD_SOURCE } from "../lib/welcome-state";
import { pointsText, summaryDraft, welcomeDraft, welcomeVideo, youTubeThumb, detailsDraft } from "../lib/welcome";
import { emailHtml } from "../lib/email-template";

const q = (p: Partial<Quote>): Quote => ({ quoteId: Math.random().toString(36).slice(2) + "aaaaaaaa", programName: "Den Conv 30yr Fixed (DU)", investorName: null, rate: 6.5, points: 0, apr: 6.55, payment: 1580, termMonths: 360, lockDays: 30, mortgageType: "Conventional", eligible: true, ...p });

test("best program: lowest payment within tolerance of par, standard program wins ties", () => {
  const quotes = [
    q({ rate: 4.25, points: 12.2, payment: 1229 }), // far from par
    q({ programName: "Den Conv 30yr Fixed HomeReady", rate: 6.375, points: 0.26, payment: 1559.67 }),
    q({ programName: "Root Conv 30yr Fixed (DU)", rate: 6.375, points: 0.44, payment: 1559.67 }),
    q({ rate: 6.49, points: -0.1, payment: 1578.53 }),
    q({ rate: 6.0, points: 0.2, payment: 1500, eligible: false }),
    q({ programName: "Den Conv 15yr Fixed (DU)", rate: 5.9, points: 0.1, payment: 2100, termMonths: 180 }),
  ];
  const { best, others } = pickBest(quotes, 0.5);
  assert.equal(best?.programName, "Root Conv 30yr Fixed (DU)");
  assert.equal(others[0].programName, "Den Conv 30yr Fixed HomeReady");
  assert.equal(best?.rate, 6.375);
  assert.ok(others.every((o) => o.programName !== best?.programName || o.termMonths !== best?.termMonths));
  assert.equal(pickBest(quotes, 0.05).best, null);
});

test("summarize lists the main ineligible reasons when nothing qualifies", () => {
  const rows = [{ quoteId: "a", pricingEngineNoteRate: 6, pricingEnginePoints: 0, monthlyPayment: 1000, eligible: false, ineligibleReasons: ["DTI Ratio = 0"] }];
  const run = summarize("2026-12-14T00:00:00Z", "job", rows, []);
  assert.equal(run.best, null);
  assert.deepEqual(run.reasons, ["DTI Ratio = 0"]);
});

test("quote request carries the borrower's answers as Optimal Blue overrides", () => {
  const r = quoteRequest({ creditScore: 750, dti: 35.123, occupancy: "PrimaryResidence" }) as { optimalBlueGetQuotesRequest: Record<string, unknown> };
  assert.equal(r.optimalBlueGetQuotesRequest.lowestMedianCreditScore, 750);
  assert.equal(r.optimalBlueGetQuotesRequest.debtToIncomeRatio, 35.12);
  assert.equal(r.optimalBlueGetQuotesRequest.compensationPaidByType, "Lender");
});

test("details link token round-trips and rejects tampering and expiry", () => {
  process.env.BORROWER_LINK_SECRET = "x".repeat(40);
  const t = detailsToken("beta", "1A070F6A-1486-4608-A845-5E5D7F01086E")!;
  assert.deepEqual(readToken(t), { env: "beta", vestaId: "1a070f6a-1486-4608-a845-5e5d7f01086e" });
  assert.equal(readToken(t.slice(0, -2) + "zz"), null);
  assert.equal(readToken(t, Date.now() + 15 * 86400_000), null);
});

const vLoan = {
  loanAmount: 1100000,
  salesContractPurchasePrice: 1200000,
  loanPurpose: "Purchase",
  currentLoanStage: "Origination",
  loanProduct: { mortgageType: "Conventional" },
  subjectProperty: { estimatedValueAmount: 1200000 },
  borrowers: [{ id: "b1", firstName: "HLA", emailAddress: "test@example.com" }],
  loanOriginator: { fullName: "Mark Ramirez", nmlsId: "1192984", email: "lo@example.com" },
};

test("missing fields: asks only what Vesta and the borrower haven't given", () => {
  assert.deepEqual(missingFields(vLoan), ["citizenship", "occupancy", "creditScore", "monthlyIncome", "monthlyDebts", "phone"]);
  assert.deepEqual(missingFields(vLoan, { citizenship: "USCitizen", occupancy: "PrimaryResidence", creditScore: 750, monthlyIncome: 20000, monthlyDebts: 500, phone: "5555551234" }), []);
  const dti = estimateDti(vLoan, { monthlyIncome: 25000, monthlyDebts: 500 })!;
  assert.ok(dti > 30 && dti < 40, String(dti));
});

test("emails: welcome has the video, details has the link, summary copies the LO and needs Mark", () => {
  process.env.WELCOME_VIDEO_URL = "https://youtu.be/dQw4w9WgXcQ";
  const loan = { id: "v-1a070f6a-1486-4608-a845-5e5d7f01086e", name: "HLA Tester", purpose: "Purchase", vesta: "#1112344" } as never;
  const w = welcomeDraft(loan, vLoan, "Mark");
  assert.match(w.body, /youtu\.be/);
  assert.match(emailHtml(w.subject, w.body), /img\.youtube\.com\/vi\/dQw4w9WgXcQ/);
  assert.equal(youTubeThumb("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3"), "https://img.youtube.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
  const d = detailsDraft(loan, vLoan, ["citizenship", "phone"], "https://admin.example/finish/abc", "Mark");
  assert.equal(d.monitor, "passed");
  assert.match(d.body, /finish\/abc/);
  const s = summaryDraft(loan, vLoan, { by: "Mark", at: "", ok: true, error: null, quote: q({ quoteId: "12345678-x", rate: 6.375, points: 0.263, payment: 1559.67 }), fees: { total: 7482.82, borrowerPaid: 6557.82, cashToClose: 106557.82, lines: [] } });
  assert.equal(s.cc, "lo@example.com");
  assert.equal(s.monitor, "flagged");
  assert.match(s.body, /6\.375%/);
  assert.match(s.body, /not locked/);
  assert.equal(pointsText(-0.5, 400000), "a lender credit of 0.5 points ($2,000)");
  assert.equal(pointsText(0, 400000), "no points (par pricing)");
});

test("a Mux playback ID wins over WELCOME_VIDEO_URL", () => {
  process.env.WELCOME_VIDEO_MUX_PLAYBACK_ID = "a4nOgmxGWg6gULfcBbAa00gXyfcwPnAFldF8RdsNyk8M";
  const v = welcomeVideo()!;
  assert.equal(v.url, "https://player.mux.com/a4nOgmxGWg6gULfcBbAa00gXyfcwPnAFldF8RdsNyk8M");
  assert.match(v.thumbnail!, /^https:\/\/image\.mux\.com\/a4nOgmxGWg6gULfcBbAa00gXyfcwPnAFldF8RdsNyk8M\/animated\.gif/);
  delete process.env.WELCOME_VIDEO_MUX_PLAYBACK_ID;
});

test("a one-unit home with no unit count gets 1 unit; multi-unit homes and set counts are left alone", async () => {
  const { unitsToFill } = await import("../lib/welcome-state");
  assert.equal(unitsToFill({ subjectProperty: { propertyType: "SingleFamily", numberOfUnits: null } }), 1);
  assert.equal(unitsToFill({ subjectProperty: { propertyType: "Condominium" } }), 1);
  assert.equal(unitsToFill({ subjectProperty: { propertyType: "TwoToFourUnitProperty", numberOfUnits: null } }), null);
  assert.equal(unitsToFill({ subjectProperty: { propertyType: "SingleFamily", numberOfUnits: 1 } }), null);
  assert.equal(unitsToFill({}), null);
});

test("pricing lead source: read from loanProduct, default homeloanagents", () => {
  assert.equal(pricingLeadSource({ loanProduct: { pricingLeadSource: "homeloanagents" } }), "homeloanagents");
  assert.equal(pricingLeadSource({ loanProduct: { pricingLeadSource: " " } }), null);
  assert.equal(pricingLeadSource({ loanProduct: null }), null);
  assert.equal(pricingLeadSource({}), null);
  assert.equal(HLA_LEAD_SOURCE(), "homeloanagents");
});
