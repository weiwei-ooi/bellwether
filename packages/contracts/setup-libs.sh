#!/usr/bin/env bash
# Fetch pinned Solidity dependencies into lib/ (kept out of git to keep the repo small).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p lib
[ -d lib/forge-std ] || git -c advice.detachedHead=false clone -q --depth 1 --branch v1.11.0 https://github.com/foundry-rs/forge-std lib/forge-std
[ -d lib/openzeppelin-contracts ] || git -c advice.detachedHead=false clone -q --depth 1 --branch v5.4.0 https://github.com/OpenZeppelin/openzeppelin-contracts lib/openzeppelin-contracts
# Uniswap v4-core 1.0.2 (types and interfaces for the refund converter). From the npm release tarball, checked
# against its published sha256; only src/ and the licences are kept. (The GitHub archive is not reachable from every
# build environment; the npm tarball is the same tagged release.)
if [ ! -d lib/v4-core/src ]; then
  V4_TGZ="$(mktemp -d)/v4-core-1.0.2.tgz"
  curl -fsSL -o "$V4_TGZ" https://registry.npmjs.org/@uniswap/v4-core/-/v4-core-1.0.2.tgz
  # sha256sum on Linux, shasum (always present on macOS) elsewhere; both exit non-zero on a mismatch.
  if command -v sha256sum >/dev/null 2>&1; then SHA256=(sha256sum); else SHA256=(shasum -a 256); fi
  echo "f3db3af55f3d0c52f16abe96e7db12443f243bca1f334962373f95c57611de49  $V4_TGZ" | "${SHA256[@]}" -c - >/dev/null
  mkdir -p lib/v4-core
  tar xzf "$V4_TGZ" -C lib/v4-core --strip-components=1 package/src package/licenses package/package.json
  rm -f "$V4_TGZ"
fi
echo "libs ready"
