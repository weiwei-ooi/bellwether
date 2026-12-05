"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ThemeToggle } from "./ThemeToggle";

const LINKS = [
  { href: "/#cls-h", label: "Results", short: "Results" }, // the home page's "Results: epochs so far" section
  { href: "/seller/sage.bellwether.eth/", label: "Sellers" },
  { href: "/me/", label: "Buyer lookup" },
  { href: "/mechanism/", label: "How it works" },
];

export function Nav() {
  const path = usePathname() ?? "/";
  // Compare whole first path segments: "/me" must not match "/mechanism".
  const seg = (p: string) => p.split("/").filter(Boolean)[0] ?? "";
  const active = (href: string) => {
    const h = href.split("#")[0]; // "/#cls-h" is the home page's epochs section
    return h === "/" ? path === "/" || seg(path) === "vault" || seg(path) === "epoch" : seg(path) === seg(h);
  };
  return (
    <header className="border-b border-line bg-bg">
      <div className="mx-auto flex max-w-page flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
        <Link href="/" className="font-serif text-xl tracking-tight">
          Bellwether
        </Link>
        <nav aria-label="Main" className="relative order-3 -mx-1 flex w-full gap-1 overflow-x-auto text-sm sm:order-none sm:w-auto">
          {LINKS.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              aria-current={active(l.href) ? "page" : undefined}
              className={`whitespace-nowrap rounded px-2 py-1 ${active(l.href) ? "bg-sunken text-ink" : "text-muted hover:text-ink"}`}
            >
              {"short" in l && l.short ? (
                <>
                  <span className="sm:hidden">{l.short}</span>
                  <span className="hidden sm:inline">{l.label}</span>
                </>
              ) : (
                l.label
              )}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-3">
          <span
            className="hidden text-xs text-muted md:inline"
            title="All test networks: the vaults run on Arbitrum Sepolia, cases go to Kleros testnet court 8 (Agentic Commerce), and seller names live on Sepolia ENS"
          >
            Arbitrum Sepolia · Kleros court 8 · Sepolia ENS
          </span>
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
