// ABIs: our two contracts (pinned copies of packages/contracts/out, refreshed by scripts/refresh-abi.ts) and the
// subset of AuthCaptureEscrow / USDC / VRF the escrow rail reads.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAbi, type Abi, type Hex } from "viem";
import { ESCROW_PKG_DIR } from "./config.js";

function load(name: string): { abi: Abi; bytecode: Hex } {
  const j = JSON.parse(readFileSync(join(ESCROW_PKG_DIR, "abi", `${name}.json`), "utf8"));
  return { abi: j.abi as Abi, bytecode: j.bytecode as Hex };
}
export const VAULT = load("BellwetherEscrowVault");
export const OPERATOR = load("BellwetherEscrowOperator");
export const vaultAbi = VAULT.abi;
export const operatorAbi = OPERATOR.abi;

const PI = "(address operator,address payer,address receiver,address token,uint120 maxAmount,uint48 preApprovalExpiry,uint48 authorizationExpiry,uint48 refundExpiry,uint16 minFeeBps,uint16 maxFeeBps,address feeReceiver,uint256 salt)";
export const escrowAbi = parseAbi([
  `function getHash(${PI} paymentInfo) view returns (bytes32)`,
  `function reclaim(${PI} paymentInfo)`,
  "function getTokenStore(address operator) view returns (address)",
  "function paymentState(bytes32) view returns (bool hasCollectedPayment, uint120 capturableAmount, uint120 refundableAmount)",
  "function PAYMENT_INFO_TYPEHASH() view returns (bytes32)",
  `event PaymentAuthorized(bytes32 indexed paymentInfoHash, ${PI} paymentInfo, uint256 amount, address tokenCollector)`,
  "event PaymentCaptured(bytes32 indexed paymentInfoHash, uint256 amount, uint256 feeAmount, address feeReceiver)",
  "event PaymentVoided(bytes32 indexed paymentInfoHash, uint256 amount)",
  "event PaymentReclaimed(bytes32 indexed paymentInfoHash, uint256 amount)",
]);
export const usdcAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function transfer(address to, uint256 value) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
]);
export const vrfCoordinatorAbi = parseAbi([
  "function getSubscription(uint256 subId) view returns (uint96 balance, uint96 nativeBalance, uint64 reqCount, address subOwner, address[] consumers)",
  "function addConsumer(uint256 subId, address consumer)",
]);
export const coreAbi = parseAbi([
  "function arbitrationCost(bytes extraData) view returns (uint256)",
  "function disputes(uint256) view returns (uint96 courtID, address arbitrated, uint8 period, bool ruled, uint256 lastPeriodChange)",
  "function getTimesPerPeriod(uint96) view returns (uint256[4])",
  "function passPeriod(uint256 disputeID)",
  "function executeRuling(uint256 disputeID)",
]);
export const evidenceAbi = parseAbi([
  "function submitEvidence(uint256 _externalDisputeID, string _evidence)",
  "event Evidence(uint256 indexed _externalDisputeID, address indexed _party, string _evidence)",
]);
