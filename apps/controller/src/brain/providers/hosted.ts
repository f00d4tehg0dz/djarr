import { BrainUnavailableError, type BrainProvider } from "../types.js";

/**
 * Placeholder for a future hosted, metered brain (subscription).
 * It always refuses, and the DJ loop treats that like "no brain": music
 * keeps playing, talk and AI picks fall back to simple rules.
 */
export class HostedProvider implements BrainProvider {
  readonly id = "hosted";
  async complete(): Promise<string> {
    throw new BrainUnavailableError("The hosted brain is not available yet.");
  }
}
