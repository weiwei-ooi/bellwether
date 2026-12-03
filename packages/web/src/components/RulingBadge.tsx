import type { SampledSale } from "@/lib/sample";
import { Badge } from "./ui";

export function RulingBadge({ s }: { s: SampledSale }) {
  switch (s.state) {
    case "liable":
      return <Badge tone="liable">Not as promised</Badge>;
    case "as-promised":
      return <Badge tone="neutral">As promised</Badge>;
    case "refused":
      return <Badge tone="pending">Refused{s.replacedBySlot !== null ? " → spare" : ""}</Badge>;
    case "in-court":
      return <Badge tone="pending">In court</Badge>;
    case "not-filed":
      return <Badge tone="pending">Not filed yet</Badge>;
    default:
      return <Badge tone="pending">Unused spare</Badge>;
  }
}
