/** InstaPay to a staff member: pick who received it (their number becomes the reference; they get asked to confirm). */
import { Badge, Select } from "@jc/ui";
import { useApi } from "../data/hooks";
import type { PaymentConfirm } from "../data/types";
import { useSession } from "../lib";

export type Receiver = { id: string; name: string; number: string };
export const isInstapay = (methodId: string | undefined) => methodId === "instapay";

export function useReceivers() { return useApi<Receiver[]>("/payment-receivers").data ?? []; }

export function ReceiverPick({ receivers, value, onPick, size = "sm" }: { receivers: Receiver[]; value: string; onPick: (r: Receiver | null) => void; size?: "sm" }) {
  const me = useSession().user?.id;
  if (!receivers.length) return null;
  return (
    <Select size={size} value={value} aria-label="مين استلمها على إنستاباي" onChange={(e) => onPick(receivers.find((r) => r.id === e.target.value) ?? null)}>
      <option value="">استلمها مين؟</option>
      {receivers.map((r) => <option key={r.id} value={r.id}>{r.name}{r.id === me ? " (أنا)" : ""} · {r.number}</option>)}
    </Select>
  );
}

const LABEL: Record<PaymentConfirm["state"], [string, "ok" | "warn" | "bad" | "neutral"]> = {
  pending: ["مستني تأكيد", "warn"], confirmed: ["اتأكد ✓", "ok"], denied: ["موصلتش", "bad"], unanswered: ["مارّدش", "neutral"],
};
export function ConfirmBadge({ c }: { c?: PaymentConfirm | null }) {
  if (!c) return null;
  const [text, tone] = LABEL[c.state];
  return <Badge tone={tone}>{c.toName} · {text}</Badge>;
}
