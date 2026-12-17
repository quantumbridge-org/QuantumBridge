import { maximumWindows } from "../../config/finality-policy.mjs";

const limits = maximumWindows(
  process.env.MAX_RESPONDER_WINDOW_S,
  process.env.MAX_INITIATOR_WINDOW_S,
);
export const MAX_RESPONDER_WINDOW_S = limits.responder;
export const MAX_INITIATOR_WINDOW_S = limits.initiator;
