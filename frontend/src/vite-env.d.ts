/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_WALLETCONNECT_PROJECT_ID?: string;
  readonly VITE_ORDERBOOK_MIRRORS?: string;
  readonly VITE_QUOTE_SIGNERS?: string;
  readonly VITE_MAX_RESPONDER_WINDOW_S?: string;
  readonly VITE_MAX_INITIATOR_WINDOW_S?: string;
}
