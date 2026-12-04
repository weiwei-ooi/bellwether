// Pure part of the ground-truth generator (tested in test/ground-truth.test.ts). It gathers the planted
// honest/cheat labels from the run records and keeps only those whose epoch is ruled ON CHAIN, whose dispute
// is the one the vault filed for that slot and sale, and whose dispute is ruled. Anything that cannot be checked
// is left out: a label must never be published while its case is in court.
//
// Sources:
//   - packages/ops/state/arbitrumSepolia-<class>.json (`filed[].cheat`, night-1 classes, written by run-class.ts),
//     cross-checked with the "intended" column of docs/showcase.md;
//   - packages/keeper/data/keeper-status.json (`vaults[].epochs[].disputes[].mode`, classes run by the keeper and
//     the live seller, e.g. class C = vault A epoch 1).
// Where two sources label the same dispute differently, that dispute is left out.
//
// Class D also records HOW a cheat cheats (keeper-status `disputes[].cheatKind`, from the seller store):
// "misattribution" (true claim, wrong section) or "falseClaim" (right section, claim it contradicts). The kind
// rides on its label through exactly the same gates (ruled epoch, matching slot, ruled dispute), and only on a
// "cheat" label. Night-1 classes carry no kind (they were all misattributions; the page shows plain "cheat").

export type Label = "honest" | "cheat";
export type CheatKind = "misattribution" | "falseClaim";
export type CandidateCase = { disputeId: string; slot: number; saleIndex: number; label: Label; kind?: CheatKind; source: string };
export type Candidate = { cls: string; vault: string; epoch: number; cases: CandidateCase[] };

export type OpsClassState = { network?: string; cls?: string; vault?: string; epoch?: string; filed?: { slot: number; saleIndex: number; disputeId: string; cheat: boolean }[] };
export type KeeperStatus = {
  network?: string;
  vaults?: { cls?: string; vault?: string; epochs?: { epoch?: string; disputes?: { disputeId?: string; slot?: number; saleIndex?: number; mode?: string; cheatKind?: string }[] }[] }[];
};

const isLabel = (s: unknown): s is Label => s === "honest" || s === "cheat";
export const isCheatKind = (s: unknown): s is CheatKind => s === "misattribution" || s === "falseClaim";
const isId = (s: unknown): s is string => typeof s === "string" && /^\d+$/.test(s);
const isIdx = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0;

export function fromOpsState(st: OpsClassState, showcase: Map<string, Label>, warn: (m: string) => void = () => {}): Candidate | null {
  if (st.network !== "arbitrumSepolia" || !st.vault || !isId(st.epoch) || !st.filed?.length) return null;
  const cases: CandidateCase[] = [];
  for (const d of st.filed) {
    if (!isId(d.disputeId) || !isIdx(d.slot) || !isIdx(d.saleIndex)) continue;
    const label: Label = d.cheat ? "cheat" : "honest";
    const doc = showcase.get(d.disputeId);
    if (doc && doc !== label) {
      warn(`dispute ${d.disputeId}: state says ${label}, showcase.md says ${doc}; skipped`);
      continue;
    }
    cases.push({ disputeId: d.disputeId, slot: d.slot, saleIndex: d.saleIndex, label, source: `ops/state ${st.cls}` });
  }
  return { cls: st.cls ?? "?", vault: st.vault, epoch: Number(st.epoch), cases };
}

export function fromKeeperStatus(ks: KeeperStatus): Candidate[] {
  if (ks.network !== "arbitrumSepolia" || !Array.isArray(ks.vaults)) return [];
  const out: Candidate[] = [];
  for (const v of ks.vaults) {
    if (!v.vault || !Array.isArray(v.epochs)) continue;
    for (const e of v.epochs) {
      if (!isId(e.epoch) || !Array.isArray(e.disputes)) continue;
      const cases: CandidateCase[] = [];
      for (const d of e.disputes)
        if (isId(d.disputeId) && isIdx(d.slot) && isIdx(d.saleIndex) && isLabel(d.mode))
          cases.push({
            disputeId: d.disputeId,
            slot: d.slot,
            saleIndex: d.saleIndex,
            label: d.mode,
            ...(d.mode === "cheat" && isCheatKind(d.cheatKind) ? { kind: d.cheatKind } : {}),
            source: `keeper ${v.cls}`,
          });
      if (cases.length) out.push({ cls: v.cls ?? "?", vault: v.vault, epoch: Number(e.epoch), cases });
    }
  }
  return out;
}

/** Merges candidates by vault + epoch. A dispute two sources label (or place) differently is dropped. */
export function mergeCandidates(list: Candidate[], warn: (m: string) => void = () => {}): Candidate[] {
  const byEpoch = new Map<string, Candidate>();
  for (const c of list) {
    const k = `${c.vault.toLowerCase()}:${c.epoch}`;
    const cur = byEpoch.get(k) ?? { cls: c.cls, vault: c.vault, epoch: c.epoch, cases: [] };
    for (const x of c.cases) {
      const prev = cur.cases.find((y) => y.disputeId === x.disputeId);
      if (!prev) cur.cases.push({ ...x });
      else if (prev.label !== x.label || prev.slot !== x.slot || prev.saleIndex !== x.saleIndex || (prev.kind && x.kind && prev.kind !== x.kind)) {
        warn(`dispute ${x.disputeId}: ${prev.source} and ${x.source} disagree; skipped`);
        prev.label = "conflict" as Label;
      } else if (!prev.kind && x.kind) prev.kind = x.kind;
    }
    byEpoch.set(k, cur);
  }
  return [...byEpoch.values()].map((c) => ({ ...c, cases: c.cases.filter((x) => isLabel(x.label)) }));
}

export type ChainReader = {
  /** Epoch status name (None, Open, Closed, InCourt, Ruled, Settled). */
  status(vault: string, epoch: number): Promise<string>;
  /** slotsOf(epoch): filed, disputeId, saleIndex per slot. */
  slots(vault: string, epoch: number): Promise<{ filed: boolean; disputeId: string; saleIndex: number }[]>;
  /** vault.disputes(id).ruled */
  disputeRuled(vault: string, disputeId: string): Promise<boolean>;
};

export type PublishedCase = { disputeId: string; slot: number; saleIndex: number; label: Label; kind?: CheatKind };
export type PublishedEpoch = { cls: string; vault: string; epoch: number; statusAtBuild: string; cases: PublishedCase[] };

/** Keeps only labels that are safe to publish now. Any read error withholds the whole epoch. */
export async function verifyOnChain(cands: Candidate[], chain: ChainReader, log: (m: string) => void = () => {}): Promise<PublishedEpoch[]> {
  const out: PublishedEpoch[] = [];
  for (const c of cands) {
    try {
      const status = await chain.status(c.vault, c.epoch);
      if (status !== "Ruled" && status !== "Settled") {
        log(`${c.cls} epoch ${c.epoch} is ${status}: labels withheld`);
        continue;
      }
      const slots = await chain.slots(c.vault, c.epoch);
      const cases: PublishedEpoch["cases"] = [];
      for (const d of c.cases) {
        const s = slots[d.slot];
        if (!s || !s.filed || s.disputeId !== d.disputeId || s.saleIndex !== d.saleIndex) {
          log(`${c.cls} dispute ${d.disputeId} does not match slot ${d.slot} on chain; skipped`);
          continue;
        }
        if (!(await chain.disputeRuled(c.vault, d.disputeId))) {
          log(`dispute ${d.disputeId} not ruled yet; skipped`);
          continue;
        }
        cases.push({ disputeId: d.disputeId, slot: d.slot, saleIndex: d.saleIndex, label: d.label, ...(d.label === "cheat" && d.kind ? { kind: d.kind } : {}) });
      }
      if (cases.length) out.push({ cls: c.cls, vault: c.vault, epoch: c.epoch, statusAtBuild: status, cases });
      log(`${c.cls} epoch ${c.epoch} (${status}): ${cases.length} labels`);
    } catch (e) {
      log(`could not verify ${c.cls} epoch ${c.epoch} (${(e as Error).message.split("\n")[0]}); withheld`);
    }
  }
  return out;
}
