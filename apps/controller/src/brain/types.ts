export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface CompleteOptions {
  /** Ask the model for a single JSON object. */
  json?: boolean;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

/** A language model the DJ can think with. One per provider. */
export interface BrainProvider {
  readonly id: string;
  complete(messages: ChatMessage[], opts?: CompleteOptions): Promise<string>;
}

export class BrainUnavailableError extends Error {}

export interface ProviderSettings {
  provider: string;
  model: string;
  baseUrl: string;
  apiKey: string;
  temperature: number;
}

export type FetchLike = typeof fetch;
