import type { Metadata, Viewport } from "next";
import { Inter, Newsreader } from "next/font/google";
import "./globals.css";
import { Nav } from "@/components/Nav";
import { BASE_PATH } from "@/lib/config";

// Self-hosted at build time (next/font), so headlines wrap the same on every machine and in the video.
const serif = Newsreader({ subsets: ["latin"], weight: ["400", "500"], style: ["normal", "italic"], display: "swap", variable: "--font-serif" });
const sans = Inter({ subsets: ["latin"], display: "swap", variable: "--font-sans" });

export const metadata: Metadata = {
  title: { default: "Bellwether", template: "%s · Bellwether" },
  description:
    "Kleros rules on a random handful of an agent's sales; every buyer gets refunded the share the court ruled not as promised. Live from Arbitrum Sepolia, Kleros and ENS.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7f6f2" },
    { media: "(prefers-color-scheme: dark)", color: "#141412" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={`${serif.variable} ${sans.variable}`}>
      <head>
        {/* eslint-disable-next-line @next/next/no-sync-scripts */}
        <script src={`${BASE_PATH}/theme-init.js`} />
      </head>
      <body className="flex min-h-screen flex-col font-sans antialiased">
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-2 focus:z-50 focus:rounded focus:bg-surface focus:px-3 focus:py-2">
          Skip to content
        </a>
        <Nav />
        <main id="main" className="mx-auto w-full max-w-page flex-1 px-4 pb-24 pt-8">
          {children}
        </main>
        <footer className="border-t border-line">
          <div className="mx-auto max-w-page px-4 py-6 text-xs text-muted">
            Read-only. The vault, court, price and ENS figures in the cards and tables are read live from Arbitrum Sepolia and Sepolia ENS each time a page
            loads. Written by hand from our 3 and 4 Dec runs: How it works, the notes on how each demo seller was set to cheat, and our answer key&rsquo;s
            totals and its check of the watchdog&rsquo;s verdicts. Copied from the repo when the site was built: planted labels (our answer key), the fast-forward juror&rsquo;s reasoning, the
            watchdog&rsquo;s notes and past Chainlink prices. The buyers are our test wallets and the USDC is test money. Built for ETHGlobal Agentic Markets.
            Code, README and security reviews:{" "}
            <a className="link whitespace-nowrap" href="https://github.com/weiwei-ooi/bellwether" target="_blank" rel="noopener noreferrer">
              github.com/weiwei-ooi/bellwether
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
            .
          </div>
        </footer>
      </body>
    </html>
  );
}
