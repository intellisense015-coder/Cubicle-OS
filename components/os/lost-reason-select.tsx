"use client";

import { SelectField } from "@/components/ui/primitives";
import { getLeadLostReasons } from "@/lib/lead-lost-reasons";

export function LostReasonSelect({ value, hint, onChange }: { value: string; hint?: string; onChange: (value: string) => void }) {
  const reasons = getLeadLostReasons();
  return <div className="lost-reason-field"><SelectField label="Lost reason" value={value} hint={hint} onChange={(event) => onChange(event.target.value)}><option value="">Select a lost reason</option>{reasons.map((reason) => <option value={reason} key={reason}>{reason}</option>)}</SelectField></div>;
}
