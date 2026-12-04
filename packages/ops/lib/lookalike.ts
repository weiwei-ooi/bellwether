// Final audit: anyone can submitEvidence on a Bellwether dispute, and the CID of the disclosed response is public, so
// a look-alike "Case file" from another address can sit next to (or before) the operator's. The registered policy's
// tie-break cannot tell them apart. Detect them (scripts/lookalike.ts) and answer with a notice from the operator.
import type { Address, Hex } from "viem";

export type EvidenceLog = { disputeId: string; party: Address; evidence: string; txHash: Hex };
export type Lookalike = { disputeId: string; party: Address; txHash: Hex; genuine: Hex | null };

const isCaseFile = (ev: string) => {
  try {
    const n = (JSON.parse(ev) as { name?: unknown }).name;
    return typeof n === "string" && /case\s*file/i.test(n);
  } catch {
    return /case\s*file/i.test(ev.slice(0, 200));
  }
};

/** Every "Case file"-named evidence item not submitted by `owner`, with the owner's genuine Case file tx if any. */
export function lookalikeCaseFiles(logs: readonly EvidenceLog[], owner: Address): Lookalike[] {
  const o = owner.toLowerCase();
  const genuine = new Map<string, Hex>();
  for (const l of logs) if (l.party.toLowerCase() === o && isCaseFile(l.evidence) && !genuine.has(l.disputeId)) genuine.set(l.disputeId, l.txHash);
  return logs.filter((l) => l.party.toLowerCase() !== o && isCaseFile(l.evidence)).map((l) => ({ disputeId: l.disputeId, party: l.party, txHash: l.txHash, genuine: genuine.get(l.disputeId) ?? null }));
}

/** The operator's notice for one look-alike (plain evidence, no file). */
export function lookalikeNotice(f: Lookalike, owner: Address): string {
  return JSON.stringify({
    name: "Notice: look-alike Case file",
    description:
      `The evidence item in tx ${f.txHash} was submitted by ${f.party}, not by the vault operator ${owner}. ` +
      `It is not the arbitrable's Case file. ` +
      (f.genuine ? `The Case file of this dispute is the one in tx ${f.genuine}, submitted by ${owner}.` : `The vault operator's Case file for this dispute follows from ${owner}.`),
  });
}
