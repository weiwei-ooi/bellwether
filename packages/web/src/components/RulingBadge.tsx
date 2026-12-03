import type { KlerosStatus } from "@/lib/chain";
import { periodName, type SampledSale } from "@/lib/sample";
import { votedRuling } from "@/lib/epochText";
import { Badge } from "./ui";

/** The court's ruling on one sampled sale. In court, it shows KlerosCore's public state: the period and, once the
 *  votes are in (Appeal or later), how the jurors voted. Never a planted label. */
export function RulingBadge({ s, kleros, bare }: { s: SampledSale; kleros?: KlerosStatus; bare?: boolean }) {
  const B = bare ? BareBadge : Badge;
  switch (s.state) {
    case "liable":
      return <B tone="liable">Not as promised</B>;
    case "as-promised":
      return <B tone="neutral">As promised</B>;
    case "refused":
      return <B tone="pending">Refused{s.replacedBySlot !== null ? " → spare" : ""}</B>;
    case "in-court": {
      if (!kleros) return <B tone="pending">In court</B>;
      const v = votedRuling(kleros);
      return (
        <B tone="pending">
          <span aria-hidden className={`inline-block h-1.5 w-1.5 rounded-full ${v === 1 ? "bg-liable" : v === 2 ? "bg-ink" : "bg-muted"}`} />
          Kleros: {periodName(kleros.period)}
          {v === 1 ? " · voted Not as promised" : v === 2 ? " · voted As promised" : kleros.period < 3 ? " · no votes yet" : ""}
        </B>
      );
    }
    case "not-filed":
      return <B tone="pending">Not filed yet</B>;
    default:
      return <B tone="pending">Unused spare</B>;
  }
}

function BareBadge({ tone, children }: { tone: "liable" | "refund" | "neutral" | "pending"; children: React.ReactNode }) {
  const cls = tone === "liable" ? "text-liable-ink" : tone === "refund" ? "text-refund-ink" : tone === "pending" ? "text-muted" : "text-ink";
  return <span className={`inline-flex items-center gap-1 whitespace-nowrap ${cls}`}>{children}</span>;
}
