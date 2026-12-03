// Prints a seller's live ENS record, read through the Universal Resolver (what a buyer agent sees).
//   tsx scripts/lookup.ts sage.bellwether.eth [--network sepolia|fork] [--json]
import { ensClient, type EnsNetwork } from "../src/clients.js";
import { GuardRefusal, resolveSeller } from "../src/guard.js";

const argv = process.argv.slice(2);
const name = argv.find((a) => !a.startsWith("--") && argv[argv.indexOf(a) - 1] !== "--network");
if (!name) {
  console.error("usage: tsx scripts/lookup.ts <name> [--network sepolia|fork] [--json]");
  process.exit(2);
}
const ni = argv.indexOf("--network");
const network = (ni >= 0 ? argv[ni + 1] : "sepolia") as EnsNetwork;
const p = await resolveSeller(name, { client: ensClient(network), parent: process.env.ENS_PARENT_NAME }).catch((e) => {
  if (!(e instanceof GuardRefusal)) throw e;
  console.error(`${e.message} (the guard would refuse this name)`);
  process.exit(1);
});
if (argv.includes("--json")) {
  console.log(JSON.stringify(p, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
} else {
  const row = (k: string, v: unknown) => console.log(`  ${k.padEnd(20)} ${v ?? "—"}`);
  console.log(`${name}  (${network}, Universal Resolver)`);
  row("payee (addr 421614)", p.payee);
  row("harm rate", p.harmRate === null ? null : p.harmRate.toFixed(2));
  row("95% CI", p.ci95);
  row("cases ruled", p.cases);
  row("epochs ruled", p.epochs);
  row("sales covered", p.sales);
  row("refunded USDC", p.refunded);
  row("last case", p.lastCase);
  row("vault", p.vault);
  row("source", p.source);
  row("updated", p.updated);
  row("endpoint", p.endpoint);
  row("payment-preference", p.paymentPreference.map((a) => `eip155:${a.chainId}:${a.address}`).join(", ") || null);
  row("agent-context", p.context);
  if (!p.payee && p.harmRate === null) console.log("  (no records: name not registered or not synced yet)");
}
