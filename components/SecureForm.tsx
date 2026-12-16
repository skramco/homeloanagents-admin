"use client";

import { useState, useTransition } from "react";
import { saveSecure } from "@/app/secure/actions";
import { STATES } from "@/lib/app-gaps";

/** The borrower's secure form: SSN (masked as typed) and the property address, only if missing. */
export function SecureForm({ token, gaps }: { token: string; gaps: string[] }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [show, setShow] = useState(false);
  if (done) return <div className="banner">Thank you. It&apos;s saved to your loan file. We&apos;ll be in touch with next steps.</div>;
  return (
    <form
      className="stack"
      style={{ gap: 14 }}
      autoComplete="off"
      action={(form) =>
        start(async () => {
          setError(null);
          const r = await saveSecure(token, form);
          if (r.ok) setDone(true);
          else setError(r.error);
        })
      }
    >
      {gaps.includes("ssn") ? (
        <label className="stack" style={{ gap: 4 }}>
          <span className="small"><strong>Social Security number</strong><span className="muted"> · needed for your Loan Estimate and credit report</span></span>
          <span className="btn-row" style={{ alignItems: "center" }}>
            <input className="input" name="ssn" type={show ? "text" : "password"} inputMode="numeric" autoComplete="off" placeholder="123-45-6789" maxLength={11} required style={{ flex: "1 1 200px" }} />
            <button type="button" className="btn link" onClick={() => setShow(!show)}>{show ? "Hide" : "Show"}</button>
          </span>
        </label>
      ) : null}
      {gaps.includes("address") ? (
        <div className="stack" style={{ gap: 6 }}>
          <span className="small"><strong>Address of the home you&apos;re buying or refinancing</strong></span>
          <input className="input" name="line" placeholder="Street address" autoComplete="street-address" required />
          <span className="btn-row">
            <input className="input" name="city" placeholder="City" required style={{ flex: "2 1 160px" }} />
            <select className="input" name="state" required defaultValue="" style={{ flex: "1 1 90px" }}>
              <option value="" disabled>State</option>
              {STATES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <input className="input" name="zip" placeholder="ZIP" inputMode="numeric" maxLength={10} required style={{ flex: "1 1 100px" }} />
          </span>
        </div>
      ) : null}
      {error ? <span className="small" style={{ color: "#A3261B" }}>{error}</span> : null}
      <button type="submit" className="btn primary" disabled={pending}>{pending ? "Saving…" : "Save to my application"}</button>
    </form>
  );
}
