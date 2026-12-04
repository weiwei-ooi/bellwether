// Friday judge fixes: the featured epoch rule (agent-run class), the watchdog strip join, the Uniswap timeline
// step, the shown harm rate next to the refund, the break-even math, ENSIP-31 decoding, agent names vs sellers, and
// endpoints that a buyer elsewhere cannot reach.
import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import { pickFeatured, shortCitation, watchdogClaimNote, watchdogStrip } from "../src/lib/watchdog";
import { withConversionStep, type Conversion } from "../src/lib/uniswap";
import { breakEven, shownRate } from "../src/lib/stats";
import { decodeInteropAddresses, describePreference, isAgentRecord } from "../src/lib/ens";
import { isLocalUrl } from "../src/lib/safe";
import { AGENTS, LABELS_PUBLIC_BEFORE_RULING, SITE, WATCHDOG, vaultLabel, watchdogNoteFor, type WatchdogData, type WatchdogNote } from "../src/lib/config";
import type { TimelineStep } from "../src/lib/chain";
import type { SampledSale } from "../src/lib/sample";

const A = SITE.vaults.find((v) => v.key === "A")!.address;
const WD = "0xFB4a0D5Ed3b9b218644D7316E572294336cc9d95";
const OTHER = "0x5E52D7Ce7C80F32b01F9b22FcE363567E86aB447";

describe("pickFeatured: the home hero", () => {
  const items = [
    { vault: A, n: 0, claimant: OTHER, refunded: true, closedAt: 100, sales: 150, smoke: false },
    { vault: A, n: 1, claimant: WD, refunded: true, closedAt: 200, sales: 65, smoke: false },
    { vault: A, n: 2, claimant: WD, refunded: false, closedAt: 300, sales: 3, smoke: false },
    { vault: "0x9D3E6724D53e875c08B9383958B5F6F05E97b7f9", n: 0, claimant: null, refunded: true, closedAt: 50, sales: 1, smoke: true },
  ];
  const note = (vault: string, epoch: number, watchdog = WD): WatchdogNote => ({ vault, epoch, watchdog, model: "m", claimTx: null, bondWei: null, note: "", purchases: [] });
  const data = (notes: WatchdogNote[]): WatchdogData => ({ address: WD, notes });
  it("features the latest refunded epoch whose claim the watchdog opened, not the one with most sales", () => {
    expect(pickFeatured(items, data([note(A, 1)]))?.n).toBe(1);
    expect(pickFeatured(items, WATCHDOG)?.n).toBe(1);
  });
  it("falls back to the most sales (never the smoke test first) without a watchdog claim", () => {
    expect(pickFeatured(items, null)?.n).toBe(0);
    expect(pickFeatured(items.map((x) => ({ ...x, claimant: null })), data([note(A, 1)]))?.n).toBe(0);
  });
  it("a claim from the watchdog's address is not the agent's claim without a published note for that epoch", () => {
    // Vault A epoch 0 was claimed from the watchdog wallet by the night-1 ops scripts; it has no note.
    const a0ByWallet = items.map((x) => (x.n === 0 && x.vault === A ? { ...x, claimant: WD, closedAt: 400 } : x));
    expect(pickFeatured(a0ByWallet, data([note(A, 1)]))?.n).toBe(1);
    // With no notes at all, the address alone features nothing by rule 2: the most sales wins.
    expect(pickFeatured(a0ByWallet, data([]))?.n).toBe(0);
    expect(pickFeatured(items, data([]))?.n).toBe(0);
  });
  it("a note signed by another wallet than the claimant does not count", () => {
    expect(pickFeatured(items, data([note(A, 1, OTHER)]))?.n).toBe(0);
    expect(watchdogClaimNote(A, 1, WD, data([note(A, 1, OTHER)]))).toBeNull();
  });
  it("watchdogClaimNote matches vault, epoch and claimant, case-insensitively", () => {
    const d = data([note(A, 1)]);
    expect(watchdogClaimNote(A.toLowerCase(), 1, WD.toUpperCase().replace("0X", "0x"), d)?.epoch).toBe(1);
    expect(watchdogClaimNote(A, 0, WD, d)).toBeNull();
    expect(watchdogClaimNote(A, 1, null, d)).toBeNull();
    expect(watchdogClaimNote(A, 1, WD, null)).toBeNull();
    // The build's data: class C (A1) is the agent's claim; A0, claimed from the same wallet, is not.
    expect(watchdogClaimNote(A, 1, WD, WATCHDOG)).not.toBeNull();
    expect(watchdogClaimNote(A, 0, WD, WATCHDOG)).toBeNull();
  });
  it("a pinned epoch wins", () => {
    expect(pickFeatured(items, data([note(A, 1)]), { vault: A.toLowerCase(), epoch: 0 })?.n).toBe(0);
  });
  it("the build's watchdog data names the class C claimant", () => {
    expect(WATCHDOG.address?.toLowerCase()).toBe(WD.toLowerCase());
    expect(watchdogNoteFor(A, 1)?.purchases.length).toBe(5);
  });
});

const slot = (o: Partial<SampledSale>): SampledSale => ({
  slot: 0,
  saleIndex: 0,
  primary: true,
  disputeId: null,
  state: "liable",
  ruling: 1,
  disclosed: true,
  responseCid: null,
  responseHash: null,
  replacedBySlot: null,
  replacesSlot: null,
  counts: true,
  ...o,
});

describe("watchdogStrip: verdicts next to live chain facts", () => {
  const note = watchdogNoteFor(A, 1)!;
  const sales = note.purchases.map((p, i) => ({ index: 60 + i, buyer: WD as Address, nonce: p.nonce as Hex }));
  const sample = [
    slot({ slot: 0, saleIndex: 60, disputeId: "235", ruling: 1, state: "liable" }),
    slot({ slot: 1, saleIndex: 20, disputeId: "236", ruling: 1 }),
    slot({ slot: 2, saleIndex: 58, disputeId: "237", ruling: 1 }),
    slot({ slot: 3, saleIndex: 50, disputeId: "238", ruling: 1 }),
    slot({ slot: 4, saleIndex: 43, disputeId: "239", ruling: 2, state: "as-promised" }),
    slot({ slot: 5, saleIndex: 61, primary: false, counts: false, state: "unused-spare", ruling: null }),
  ];
  it("counts the watchdog's flags and the court's sample separately", () => {
    const st = watchdogStrip(note, WD, sales, sample)!;
    expect(st.flagged).toBe(4);
    expect(st.courtLiable).toBe(4);
    expect(st.courtDecided).toBe(5);
    expect(st.rows.map((r) => r.saleIndex)).toEqual([60, 61, 62, 63, 64]);
    // Only a counting slot is "sampled": the unused spare that drew sale 62 is not.
    expect(st.sampledPurchases).toBe(1);
    expect(st.rows[0].slot?.disputeId).toBe("235");
    expect(st.rows[1].slot).toBeNull();
  });
  it("shows nothing when the note's buyer did not open this epoch's claim", () => {
    expect(watchdogStrip(note, OTHER, sales, sample)).toBeNull();
    expect(watchdogStrip(note, null, sales, sample)).toBeNull();
  });
  it("never matches a purchase to a sale bought by another wallet with the same nonce", () => {
    const st = watchdogStrip(note, WD, sales.map((s) => ({ ...s, buyer: OTHER as Address })), sample)!;
    expect(st.rows.every((r) => r.saleIndex === null && r.slot === null)).toBe(true);
  });
  it("shortens citation titles without changing the section", () => {
    expect(shortCitation('ERC-20: Token Standard, section "transfer"')).toBe('ERC-20, section "transfer"');
    expect(shortCitation('EIP-1559: Fee market change for ETH 1.0 chain, section "Increased Max Block Size/Complexity"')).toBe('EIP-1559, section "Increased Max Block Size/Complexity"');
    expect(shortCitation(null)).toBeNull();
  });
});

describe("withConversionStep: the Uniswap step on the epoch timeline", () => {
  const steps: TimelineStep[] = ["sales", "close", "distributed", "released"].map((key) => ({ key, label: key, state: "done", detail: "", time: null, txs: [] }));
  const c = (o: Partial<Conversion>): Conversion => ({
    kind: "converted",
    vault: A,
    epoch: 1,
    buyer: WD as Address,
    index: 60,
    usdc: 16000n,
    assetOut: "0x0000000000000000000000000000000000000000",
    amountOut: 9983844800503n,
    reason: null,
    txHash: `0x${"1".repeat(64)}`,
    block: 334842391n,
    logIndex: 1,
    asset: "ETH",
    chainlink: null,
    effective: null,
    bpsWorse: null,
    reasonName: null,
    time: 1764813000,
    ...o,
  });
  it("adds nothing without conversions", () => {
    expect(withConversionStep(steps, [])).toBe(steps);
  });
  it("inserts 'Converted (Uniswap v4)' right after Distributed, with the first conversion's time", () => {
    const out = withConversionStep(steps, [c({}), c({ index: 61, logIndex: 2, time: 1764813100 }), c({ kind: "fell-back", index: 5, buyer: OTHER as Address, amountOut: 0n, txHash: `0x${"2".repeat(64)}`, block: 334842400n })]);
    expect(out.map((s) => s.key)).toEqual(["sales", "close", "distributed", "converted", "released"]);
    const s = out[3];
    expect(s.label).toBe("Converted (Uniswap v4)");
    expect(s.time).toBe(1764813000);
    expect(s.detail).toContain("2 refunds (1 wallet) taken in ETH");
    expect(s.detail).toContain("0.032 USDC");
    expect(s.detail).toContain("1 order fell back");
    expect(s.txs.length).toBe(2);
  });
});

describe("shownRate: the harm rate reads like the refund", () => {
  it("1/3 shows 0.333 next to 33.3% (the stored record value is 0.34)", () => {
    expect(shownRate(1, 3)).toEqual({ text: "0.333", stored: "0.34", exact: false });
  });
  it("k = 5 rates are exact at two decimals", () => {
    expect(shownRate(2, 5)).toEqual({ text: "0.40", stored: "0.40", exact: true });
    expect(shownRate(4, 5).text).toBe("0.80");
  });
});

describe("breakEven", () => {
  it("k x fee x ETH price, over the target share", () => {
    const r = breakEven({ k: 5, feeEth: 0.00081, ethUsd: 1600, pricePerSale: 0.02, targetPct: 5 })!;
    expect(r.courtUsd).toBeCloseTo(6.48, 6);
    expect(r.revenueUsd).toBeCloseTo(129.6, 6);
    expect(r.sales).toBe(6480);
  });
  it("rejects zero or non-numbers", () => {
    expect(breakEven({ k: 0, feeEth: 0.00081, ethUsd: 1600, pricePerSale: 0.02, targetPct: 5 })).toBeNull();
    expect(breakEven({ k: 5, feeEth: Number.NaN, ethUsd: 1600, pricePerSale: 0.02, targetPct: 5 })).toBeNull();
  });
});

describe("ENSIP-31 payment-preference and agent names", () => {
  // watchdog.bellwether.eth on Sepolia (packages/uniswap/state/arbitrumSepolia.json ensWatchdog.paymentPreference).
  const PREF = "0x0001000003066eee14eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee0001000003066eee1475faf114eafb1bdbe2f0316df893fd58ce46aa4d" as Hex;
  it("decodes the watchdog's preference: native ETH, then USDC, on Arbitrum Sepolia", () => {
    expect(decodeInteropAddresses(PREF).map((e) => e.chainId)).toEqual([421614n, 421614n]);
    expect(describePreference(PREF)!.map((e) => e.text)).toEqual(["native ETH on Arbitrum Sepolia", "USDC on Arbitrum Sepolia"]);
  });
  it("not set is an empty list; garbage is null", () => {
    expect(describePreference(null)).toEqual([]);
    expect(describePreference("0x0001" as Hex)).toBeNull();
  });
  const texts = (o: Record<string, string | null> = {}) => ({ "eth.bellwether.harm-rate": null, description: null, ...o });
  it("an address that is not a vault and no Bellwether record is an agent; a seller is not", () => {
    expect(isAgentRecord({ texts: texts({ description: "watchdog" }), payee: WD as Address, preference: PREF })).toBe(true);
    expect(isAgentRecord({ texts: texts({ "eth.bellwether.harm-rate": "0.60" }), payee: A, preference: null })).toBe(false);
    expect(isAgentRecord({ texts: texts(), payee: A, preference: null })).toBe(false);
    expect(isAgentRecord({ texts: texts(), payee: null, preference: null })).toBe(false);
  });
  it("the build lists the watchdog name as an agent, with its wallet", () => {
    expect(AGENTS.find((a) => a.name === "watchdog.bellwether.eth")?.address?.toLowerCase()).toBe(WD.toLowerCase());
  });
});

describe("labels and names", () => {
  it("the smoke vault has a human label", () => {
    expect(vaultLabel("smoke")).toBe("Smoke test vault");
    expect(vaultLabel("A")).toBe("vault A");
  });
  it("night-1 cases are the ones whose labels were public before the rulings; class C is not", () => {
    expect(LABELS_PUBLIC_BEFORE_RULING.has("226")).toBe(true);
    expect(LABELS_PUBLIC_BEFORE_RULING.has("234")).toBe(true);
    expect(LABELS_PUBLIC_BEFORE_RULING.has("235")).toBe(false);
  });
  it("loopback and private endpoints are not public", () => {
    for (const u of ["http://127.0.0.1:4021/answer", "http://localhost:4021", "http://10.0.0.5/x", "http://192.168.1.2:80", "http://172.20.0.1", "http://[::1]:4021", "http://seller.local/x"])
      expect(isLocalUrl(u)).toBe(true);
    for (const u of ["https://api.example.com/answer", "http://172.32.0.1", "https://8.8.8.8"]) expect(isLocalUrl(u)).toBe(false);
  });
});

// Type-only use, so the note type stays in sync with the generated file.
const _n: WatchdogNote | null = watchdogNoteFor(A, 1);
void _n;
