// ABIs shared by the browser (src/lib/uniswap.ts) and the build (scripts/sync-data.ts). No other imports.
import { parseAbi } from "viem";

export const converterEventsAbi = parseAbi([
  "event RefundConverted(address indexed vault, uint256 indexed epoch, address indexed buyer, uint256 saleIndex, uint256 usdcIn, address assetOut, uint256 amountOut)",
  "event ConversionFellBack(address indexed vault, uint256 indexed epoch, address indexed buyer, uint256 saleIndex, uint256 usdcReturned, bytes reason)",
]);
export const chainlinkAbi = parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function getRoundData(uint80 roundId) view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);
