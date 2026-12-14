"use client";

import { useState, useTransition } from "react";
import { saveDetails } from "@/app/finish/actions";
import { CITIZENSHIP, CREDIT, FIELD_LABEL, OCCUPANCY, type FieldId } from "@/lib/welcome-fields";

/** The borrower's details form: only the fields the loan is missing. */
export function FinishForm({ token, fields }: { token: string; fields: string[] }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const has = (f: FieldId) => fields.includes(f);
  if (done)
    return (
      <div className="banner">Thank you. We&apos;ll email you the program we find, usually the same business day.</div>
    );
  const label = (f: FieldId, hint?: string) => (
    <span className="small">
      <strong>{FIELD_LABEL[f]}</strong>
      {hint ? <span className="muted"> · {hint}</span> : null}
    </span>
  );
  return (
    <form
      className="stack"
      style={{ gap: 14 }}
      action={(form) =>
        start(async () => {
          setError(null);
          const r = await saveDetails(token, form);
          if (r.ok) setDone(true);
          else setError(r.error);
        })
      }
    >
      {has("citizenship") ? (
        <label className="stack" style={{ gap: 4 }}>
          {label("citizenship")}
          <select className="input" name="citizenship" required defaultValue="">
            <option value="" disabled>Choose one</option>
            {CITIZENSHIP.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
          </select>
        </label>
      ) : null}
      {has("occupancy") ? (
        <label className="stack" style={{ gap: 4 }}>
          {label("occupancy")}
          <select className="input" name="occupancy" required defaultValue="">
            <option value="" disabled>Choose one</option>
            {OCCUPANCY.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
          </select>
        </label>
      ) : null}
      {has("creditScore") ? (
        <label className="stack" style={{ gap: 4 }}>
          {label("creditScore", "your best guess is fine")}
          <select className="input" name="creditScore" required defaultValue="">
            <option value="" disabled>Choose a range</option>
            {CREDIT.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
          </select>
        </label>
      ) : null}
      {has("monthlyIncome") ? (
        <label className="stack" style={{ gap: 4 }}>
          {label("monthlyIncome", "all borrowers, all sources")}
          <input className="input" name="monthlyIncome" inputMode="numeric" placeholder="$8,500" required />
        </label>
      ) : null}
      {has("monthlyDebts") ? (
        <label className="stack" style={{ gap: 4 }}>
          {label("monthlyDebts", "car, student loans, credit card minimums; 0 if none")}
          <input className="input" name="monthlyDebts" inputMode="numeric" placeholder="$650" required />
        </label>
      ) : null}
      {has("military") ? (
        <label className="stack" style={{ gap: 4 }}>
          {label("military", "veteran, active duty, or surviving spouse")}
          <select className="input" name="military" required defaultValue="">
            <option value="" disabled>Choose one</option>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
        </label>
      ) : null}
      {has("phone") ? (
        <label className="stack" style={{ gap: 4 }}>
          {label("phone")}
          <input className="input" name="phone" type="tel" inputMode="tel" placeholder="(555) 555-1234" required />
        </label>
      ) : null}
      {error ? <div className="banner warn">{error}</div> : null}
      <div className="btn-row">
        <button type="submit" className="btn primary" disabled={pending}>{pending ? "Saving..." : "Send my details"}</button>
      </div>
    </form>
  );
}
