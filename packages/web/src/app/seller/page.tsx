"use client";
// Query-string route for any seller name: /seller/?name=foo.bellwether.eth
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { SellerView } from "@/components/SellerView";
import { LoadingBlock } from "@/components/ui";

function Inner() {
  // An empty or blank ?name= falls back to the default seller, same as no ?name= at all.
  // Lowercased so SAGE.bellwether.eth gets the same page (demo note, highlighted tab) as sage.bellwether.eth.
  const name = (useSearchParams().get("name") ?? "").trim().toLowerCase() || "sage.bellwether.eth";
  return <SellerView name={name} />;
}

export default function Page() {
  return (
    <Suspense fallback={<LoadingBlock />}>
      <Inner />
    </Suspense>
  );
}
