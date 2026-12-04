import type { Metadata } from "next";
import { Suspense } from "react";
import { BuyerLookup } from "@/components/BuyerLookup";
import { LoadingBlock } from "@/components/ui";

export const metadata: Metadata = { title: "Buyer lookup" };

// BuyerLookup reads ?address= with useSearchParams, which a static export needs inside a Suspense boundary.
export default function Page() {
  return (
    <Suspense fallback={<LoadingBlock />}>
      <BuyerLookup />
    </Suspense>
  );
}
