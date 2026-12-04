import { SchemeNetworkFacilitator, PaymentPayload, PaymentRequirements, FacilitatorContext, VerifyResponse, SettleResponse } from '@x402/core/types';
import { PendingSettlementStore } from '@x402/core/facilitator';
import { B as BatchSettlementFacilitatorEvmSigner, A as AuthorizerSigner } from '../../types-BZPfb-t8.mjs';
import 'viem';
import '../../signer-lR200mAe.mjs';

interface BatchSettlementEvmSchemeConfig {
    /**
     * Allowlist of factory contract addresses (hex strings, case-insensitive) the facilitator
     * will call to deploy an undeployed (ERC-6492 counterfactual) smart wallet before an
     * ERC-3009 deposit. An empty or omitted list denies all factory deployment (feature
     * disabled by default).
     *
     * @default []
     */
    eip6492AllowedFactories?: string[];
    /**
     * Lets a retried deposit settle for the same authorization reconcile
     * against an already-broadcast transaction instead of re-broadcasting
     * (see {@link PendingSettlementStore}). Only the deposit settle path
     * consults this store; claim/settle/refund are single-signature onchain
     * calls with no equivalent broadcast-then-reconcile flow. Defaults to a
     * fresh in-memory store shared across all deposit settle calls on this
     * scheme instance. Inject a shared, network-backed implementation (e.g.
     * Redis) for a multi-instance facilitator so a settle retry landing on a
     * different replica still reconciles correctly.
     */
    pendingSettlementStore?: PendingSettlementStore;
    /**
     * Declares that the host authenticates `/settle` callers out of band (for example in the
     * HTTP layer in front of this scheme) and only forwards a refund from the service that
     * created the channel. When `true`, the scheme advertises `delegatedRefund: true` in
     * `/supported` and signs a refund that carries no `refundAuthorizerSignature` with
     * `authorizerSigner`. This scheme performs no authentication itself: setting it without
     * that authentication lets any caller refund any channel that delegates to this
     * facilitator. Requires `authorizerSigner`.
     *
     * @default false
     */
    delegatedRefund?: boolean;
}
/**
 * Facilitator-side implementation of the `batch-settlement` scheme for EVM networks.
 *
 * Routes incoming verify/settle requests to the appropriate handler based on payload
 * type (deposit, voucher, claim, settle, refund).
 */
declare class BatchSettlementEvmScheme implements SchemeNetworkFacilitator {
    private readonly signer;
    private readonly authorizerSigner?;
    readonly scheme: "batch-settlement";
    readonly caipFamily = "eip155:*";
    private readonly config;
    private readonly pendingStore;
    /**
     * Creates a facilitator scheme for verifying and settling batch-settlement payments.
     *
     * @param signer - Facilitator EVM signer(s) used for tx submission and onchain reads. Its
     *   `waitForTransactionReceipt` must return the receipt `logs`.
     * @param authorizerSigner - Optional dedicated key that provides EIP-712 signatures for
     *   `claimWithSignature` / `refundWithSignature`. When provided, the facilitator advertises
     *   its address as `receiverAuthorizer` in `/supported` and signs a missing claim authorizer
     *   signature using this key when the server omits it. Refunds are not signed on the server's
     *   behalf unless `config.delegatedRefund` is set: otherwise a refund without
     *   `refundAuthorizerSignature` is rejected, since this scheme has no `/settle` caller
     *   authentication.
     * @param config - Optional configuration (e.g. ERC-6492 factory allowlist, `delegatedRefund`).
     */
    constructor(signer: BatchSettlementFacilitatorEvmSigner, authorizerSigner?: AuthorizerSigner | undefined, config?: BatchSettlementEvmSchemeConfig);
    /**
     * Returns facilitator-specific extra fields to be merged into payment requirements.
     *
     * Exposes the configured `receiverAuthorizer` address so the server and client can
     * embed it in `ChannelConfig`. Returns `undefined` when no authorizer signer is
     * configured, signalling that servers must supply their own authorizer signatures.
     *
     * @param _ - Network identifier (unused).
     * @returns Extra fields containing `receiverAuthorizer` and `delegatedRefund`, or `undefined`.
     */
    getExtra(_: string): {
        receiverAuthorizer: `0x${string}`;
        delegatedRefund: boolean;
    } | undefined;
    /**
     * Returns all facilitator signer addresses available for the given network.
     *
     * @param _ - Network identifier (unused).
     * @returns Array of hex addresses.
     */
    getSigners(_: string): `0x${string}`[];
    /**
     * Verifies a payment payload (deposit or voucher) without executing settlement.
     *
     * @param payload - The x402 payment payload envelope.
     * @param requirements - Server payment requirements (scheme, network, asset, amount).
     * @param context - Optional facilitator extension context.
     * @param _ - Payment required extensions (unused; reserved for interface parity)
     * @returns A {@link VerifyResponse} indicating validity with payer and channel state in `extra`.
     */
    verify(payload: PaymentPayload, requirements: PaymentRequirements, context?: FacilitatorContext, _?: Record<string, unknown>): Promise<VerifyResponse>;
    /**
     * Executes settlement for a payment payload.
     *
     * Dispatches to the correct handler based on payload settle action:
     * - `deposit` → onchain `deposit(config, amount, collector, collectorData)`
     * - `claim` → onchain `claimWithSignature(VoucherClaim[], bytes)`
     * - `settle` → onchain `settle(receiver, token)`
     * - `refund` → optional claim + onchain `refundWithSignature(config, amount, nonce, sig)`
     *
     * @param payload - The x402 payment payload envelope.
     * @param requirements - Server payment requirements.
     * @param context - Optional facilitator extension context.
     * @returns A {@link SettleResponse} with the transaction hash on success.
     */
    settle(payload: PaymentPayload, requirements: PaymentRequirements, context?: FacilitatorContext): Promise<SettleResponse>;
}

export { BatchSettlementEvmScheme, type BatchSettlementEvmSchemeConfig, BatchSettlementFacilitatorEvmSigner };
