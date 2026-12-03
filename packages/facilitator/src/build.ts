import { x402Facilitator } from "@x402/core/facilitator";
import { ExactEvmScheme } from "@x402/evm/exact/facilitator";
import type { PrivateKeyAccount } from "viem/accounts";
import type { Network, NetworkName } from "../../ops/lib/config.js";
import { allowlistFromDeployments } from "./allowlist.js";
import { facilitatorClients, withNonceManager } from "./chain.js";
import { BellwetherExactScheme } from "./scheme.js";

/** x402Facilitator with BellwetherExactScheme registered on the network's CAIP-2 id. */
export function buildFacilitator(net: Network, deployments: NetworkName, account: PrivateKeyAccount, log: (m: string) => void = console.log) {
  const allow = allowlistFromDeployments(deployments);
  if (allow.chainId !== net.chainId) throw new Error(`deployments ${deployments} are for chain ${allow.chainId}, RPC is ${net.chainId}`);
  const { evmSigner, settler } = facilitatorClients(net, withNonceManager(account));
  const scheme = new BellwetherExactScheme(new ExactEvmScheme(evmSigner), settler, allow, log);
  const facilitator = new x402Facilitator().register(`eip155:${net.chainId}`, scheme);
  return { facilitator, allow, scheme };
}
