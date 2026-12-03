import type { Metadata } from "next";
import { EpochView } from "@/components/EpochView";
import { FFWD, SITE } from "@/lib/config";

// Routing only: one static page per (vault, epoch) known at build time. The page content is read live in the
// browser; an epoch opened after the build is reachable at /epoch/?vault=0x…&n=N.
export const dynamicParams = false;

export function generateStaticParams() {
  // The Kleros vaults, then the fast-forward demo vault (not Kleros).
  return [...SITE.vaults, ...FFWD.vaults].flatMap((v) => v.epochs.map((n) => ({ address: v.address, n: String(n) })));
}

type P = { params: Promise<{ address: string; n: string }> };

export async function generateMetadata({ params }: P): Promise<Metadata> {
  const { address, n } = await params;
  const v = SITE.vaults.find((x) => x.address === address);
  if (!v && FFWD.vaults.some((x) => x.address === address)) return { title: `Fast-forward (not Kleros) · epoch ${n}` };
  return { title: `${v?.sellerName ?? "Vault"} · epoch ${n}` };
}

export default async function Page({ params }: P) {
  const { address, n } = await params;
  return <EpochView vault={address} n={Number(n)} />;
}
