import type { Metadata } from "next";
import { BuyerLookup } from "@/components/BuyerLookup";

export const metadata: Metadata = { title: "Buyer lookup" };

export default function Page() {
  return <BuyerLookup />;
}
