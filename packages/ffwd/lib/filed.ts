// Which filed slots of the ffwd epoch the demo state lacks (night-2 review N2-M3). Pure, so a resume after a
// failure between fileDisputes being mined and the state being saved is testable without a chain.
import type { Hex } from "viem";
import type { FiledCase } from "./net.js";

export type SlotRow = { saleIndex: number | bigint; filed: boolean; disputeId: bigint };

/** status >= InCourt and the vault has a filed slot that R.filed does not: the state must be rebuilt from the vault. */
export const needsFiledSync = (status: number, slots: readonly SlotRow[], filed: readonly { slot: number }[]) =>
  status >= 3 && slots.some((sl, slot) => sl.filed && !filed.some((f) => f.slot === slot));

/** The FiledCase entries to append, from slotsOf + courts + salesPage, mapping each sale to its showcase index. */
export function filedToAdd(
  slots: readonly SlotRow[],
  primary: number,
  page: readonly { buyer: Hex }[],
  byBuyer: ReadonlyMap<string, number>,
  filed: readonly { slot: number }[],
  fileTxOf: (slot: number) => Hex,
): FiledCase[] {
  const out: FiledCase[] = [];
  slots.forEach((sl, slot) => {
    if (!sl.filed || filed.some((f) => f.slot === slot)) return;
    const sale = page[Number(sl.saleIndex)];
    const i = sale ? byBuyer.get(sale.buyer.toLowerCase()) : undefined;
    if (i === undefined) throw new Error(`slot ${slot}: sale ${sl.saleIndex} is not one of the ffwd sales`);
    out.push({ slot, primary: slot < primary, saleIndex: Number(sl.saleIndex), showcaseIndex: i, disputeId: sl.disputeId.toString(), fileTx: fileTxOf(slot) });
  });
  return out;
}
