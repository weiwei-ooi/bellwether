"use client";
// Query-string route for any epoch, including ones opened after the site was built: /epoch/?vault=0x…&n=1
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { EpochView } from "@/components/EpochView";
import { LoadingBlock } from "@/components/ui";

function Inner() {
  const q = useSearchParams();
  const vault = q.get("vault") ?? "";
  const n = q.get("n");
  return <EpochView vault={vault} n={n !== null && /^\d+$/.test(n) ? Number(n) : -1} />;
}

export default function Page() {
  return (
    <Suspense fallback={<LoadingBlock />}>
      <Inner />
    </Suspense>
  );
}
