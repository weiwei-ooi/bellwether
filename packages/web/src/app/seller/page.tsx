"use client";
// Query-string route for any seller name: /seller/?name=foo.bellwether.eth
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { SellerView } from "@/components/SellerView";
import { LoadingBlock } from "@/components/ui";

function Inner() {
  const name = useSearchParams().get("name") ?? "sage.bellwether.eth";
  return <SellerView name={name} />;
}

export default function Page() {
  return (
    <Suspense fallback={<LoadingBlock />}>
      <Inner />
    </Suspense>
  );
}
