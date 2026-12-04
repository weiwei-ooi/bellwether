// Sweep (epoch UI): pure helpers behind the 404 hint, the not-a-vault error state and the shown seller name.
import { describe, expect, it } from "vitest";
import { isAddress } from "viem";
import { FFWD, SITE, displaySellerName, isNotAVault, notFoundHint } from "../src/lib/config";

const A = SITE.vaults[0];

describe("sweep: 404 page hint", () => {
  it("a built epoch reached by a lowercase address links to the checksummed static page", () => {
    const n = A.epochs[0];
    const h = notFoundHint(`/bellwether/vault/${A.address.toLowerCase()}/epoch/${n}/`, "/bellwether");
    expect(h?.href).toBe(`/vault/${A.address}/epoch/${n}/`);
  });
  it("an epoch not built goes to the live query route, without the base path (next/link adds it)", () => {
    const n = Math.max(...A.epochs) + 1;
    const h = notFoundHint(`/bellwether/vault/${A.address}/epoch/${n}/`, "/bellwether");
    expect(h?.href).toBe(`/epoch/?vault=${A.address}&n=${n}`);
    expect(h?.href.startsWith("/bellwether")).toBe(false);
  });
  it("a seller name not built goes to the live seller route", () => {
    expect(notFoundHint("/bellwether/seller/nobody.eth/", "/bellwether")?.href).toBe("/seller/?name=nobody.eth");
  });
  it("works with no base path, and other paths get no hint", () => {
    expect(notFoundHint("/seller/nobody.eth/", "")?.href).toBe("/seller/?name=nobody.eth");
    expect(notFoundHint("/bellwether/nope/", "/bellwether")).toBeNull();
    expect(notFoundHint("/bellwether/seller/%E0%A4%A/", "/bellwether")).toBeNull();
    expect(notFoundHint(`/bellwether/vault/${A.address}/epoch/99999999999999999999/`, "/bellwether")).toBeNull();
  });
});

describe("sweep: not-a-vault error", () => {
  it("matches the chain.ts NotAVault error by name and the raw viem zero-data error", () => {
    const e = new Error("There is no Bellwether vault at 0x… on Arbitrum Sepolia");
    e.name = "NotAVault";
    expect(isNotAVault(e)).toBe(true);
    expect(isNotAVault(new Error('The contract function "sellerName" returned no data ("0x").'))).toBe(true);
  });
  it("an RPC failure stays retryable", () => {
    expect(isNotAVault(new Error("HTTP request failed. Status: 429"))).toBe(false);
    expect(isNotAVault("returned no data")).toBe(false);
  });
});

describe("sweep: epoch link validation", () => {
  it("a wrong-checksum address is accepted when case is not enforced", () => {
    const bad = "0x634601BBb43f0348594e5c1c56b8f9cb1b5ae179";
    expect(isAddress(bad)).toBe(false);
    expect(isAddress(bad, { strict: false })).toBe(true);
  });
  it("a huge epoch number is not a safe integer", () => {
    expect(Number.isSafeInteger(Number("99999999999999999999"))).toBe(false);
  });
});

describe("sweep: shown seller name", () => {
  it("drops the fast-forward vault's ' ffwd' suffix and leaves other names alone", () => {
    for (const v of FFWD.vaults) expect(displaySellerName(v.sellerName)).not.toMatch(/ffwd/);
    expect(displaySellerName("Sage Research API ffwd")).toBe("Sage Research API");
    expect(displaySellerName(A.sellerName)).toBe(A.sellerName);
  });
});
