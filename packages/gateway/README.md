# QuantumBridge Gateway

The bundled registry uses Sepolia as the Ethereum hub and the pinned QRL v3
testnet. Direct routes open the existing QuantaSwap order book with the selected
pair. External routing is disabled in the bundled registry. Run the offline
gateway tests with `npm test` in this directory.

For a reviewed testnet deployment, supply `gatewayOptions` when mounting the
frontend App. A registry override enables external routing using explicit
source chains, source tokens, contracts, liquidity bounds and bridge names.
The hub chain and approved hub assets are pinned by the frontend. Provide a
`RouteAdapter` (for example `lifiAdapter(client, config)`) and an independent
`verifyBridgeLink` implementation for the approved bridge. The LI.FI adapter
passes the integrator, fee and bridge allowlist to the injected client. Its
transport must decode and validate the source transaction, obtain wallet
consent, and persist a recoverable operation ID before submitting. The default
integrator is QuantumBridge and the default fee fraction is 0.01. Dry-run
suppresses submission. No production endpoint or credential is bundled.

The destination RPC verifies hub chain identity, canonical finalized inclusion,
exact received amount, and recipient. A bridge-specific proof must link the
source and destination transaction to the journey. Native receipts currently
support direct transfers. Internal native transfers require a trace-aware
verifier before enabling a route that uses them.

Journey mutations use compare-and-set. Browser writers hold a Web Lock across
the read and write and retain only public journey terms and transaction IDs in
this ledger. A server can supply a transactional JourneyStore. Resume reconciles
the stable operation ID without broadcasting. If a wallet was interrupted before
it returned any recoverable evidence, the journey stays pending while the
connector reconciles it. Stage 2 uses a fresh maker-signed QuantaSwap quote and
separate user approval. The existing swap recovery record still owns any
credentials it needs. Activity entries link to the existing withdraw and refund
actions, which re-evaluate the chain before moving funds.

## Default testnet adapters

The registry defaults to CCTP and Mayan. An explicit enabled-adapter list is
required for LI.FI. All external chains stay disabled in the bundled preview.
Supply an approved registry override, bridge proof reader and wallet
transport in App's `gatewayOptions.cctp` and/or `gatewayOptions.mayan`.
Neither transport is required for the direct Sepolia route.

CCTP is USDC only. Its registry rows pin the testnet token and source
messenger for Base, Arbitrum, Polygon, Optimism, Avalanche, Solana, Sui and
Stellar. The transport validates signed source instructions, native USDC and
the exact mint recipient. Stellar requires seven-decimal input aligned to the
six-decimal CCTP message amount and conversion from the issuer asset ID to
the chain's contract representation. For recovery, read the burn and
attestation and mint with separate consent. A CCTP burn has no source
refund path.

Mayan accepts routes from the provider's documented testnet sources subject
to an operator-pinned route contract and token allowlist. A referral uses a
source-family referrer address and 0–100 basis points. This configuration
does not establish live liquidity or BNB Testnet availability. Connectors
must use testnet endpoints, validate exact wallet payloads, and independently
prove the source-to-destination link before HTLC progression.

References [Circle domains](https://developers.circle.com/cctp/concepts/supported-chains-and-domains),
[Circle testnet assets](https://developers.circle.com/stablecoins/usdc-contract-addresses),
[Circle Stellar contracts](https://developers.circle.com/cctp/references/stellar-contracts),
[Mayan testnet support](https://github.com/mayan-finance/wormhole-sdk-route/blob/main/src/utils.ts).
