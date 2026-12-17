// Match chain ID and genesis together before loading a deployment profile.
export const rc1QrlChainId = "32382";
export const rc1QrlGenesisHash =
  "0x880e3f8219e3973925460db9301c8a7c5a749ba112bf53d2cf147753d9a95aab5b9daea6da1e87e9d55ec622db2e98bf71b6728e1b8a65585d7a59b93785b1e7";

const qrlGenesisByChain = new Map([
  [
    "3151910",
    "0xf0866f8b77f56b0cc5e179300fd361a97e066df706f131a57dbb062f6f8a05ad3ccb7c4b3373565e75a8e5efff0d7d3fe06c6f3484058945d885e18b71089d10",
  ],
  [rc1QrlChainId, rc1QrlGenesisHash],
]);

export function matchesQrlNetwork(chainId, genesisHash) {
  return typeof genesisHash === "string" && qrlGenesisByChain.get(chainId) === genesisHash;
}
