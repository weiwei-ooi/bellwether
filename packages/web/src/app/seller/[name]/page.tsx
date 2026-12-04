import type { Metadata } from "next";
import { SellerView } from "@/components/SellerView";
import { AGENTS, SITE } from "@/lib/config";

export const dynamicParams = false;

export function generateStaticParams() {
  return [...SITE.sellers, ...AGENTS.map((a) => a.name)].map((name) => ({ name }));
}

type P = { params: Promise<{ name: string }> };

export async function generateMetadata({ params }: P): Promise<Metadata> {
  return { title: decodeURIComponent((await params).name) };
}

export default async function Page({ params }: P) {
  return <SellerView name={decodeURIComponent((await params).name)} />;
}
