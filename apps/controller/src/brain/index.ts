import { AnthropicProvider } from "./providers/anthropic.js";
import { GeminiProvider } from "./providers/gemini.js";
import { HostedProvider } from "./providers/hosted.js";
import { OllamaProvider } from "./providers/ollama.js";
import { OpenAICompatibleProvider } from "./providers/openai.js";
import {
  BrainUnavailableError,
  type BrainProvider,
  type ChatMessage,
  type CompleteOptions,
  type FetchLike,
  type ProviderSettings,
} from "./types.js";

export * from "./types.js";

class NoBrain implements BrainProvider {
  readonly id = "none";
  async complete(): Promise<string> {
    throw new BrainUnavailableError("No brain configured.");
  }
}

export function createBrain(s: ProviderSettings, fetchImpl: FetchLike = fetch): BrainProvider {
  switch (s.provider) {
    case "ollama":
      return new OllamaProvider(s, fetchImpl);
    case "openai":
      return new OpenAICompatibleProvider(s, fetchImpl);
    case "anthropic":
      return new AnthropicProvider(s, fetchImpl);
    case "gemini":
      return new GeminiProvider(s, fetchImpl);
    case "hosted":
      return new HostedProvider();
    default:
      return new NoBrain();
  }
}

/**
 * Pull the first JSON object out of a model reply. Small models sometimes
 * wrap JSON in prose or code fences, or prefix it with a <think> block.
 */
export function extractJson<T = unknown>(text: string): T | null {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    // fall through to a scan for the outermost {...}
  }
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}

/** Ask for JSON, retrying once if the reply doesn't parse. */
export async function completeJson<T>(
  brain: BrainProvider,
  messages: ChatMessage[],
  opts: CompleteOptions = {},
): Promise<T | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await brain.complete(messages, { ...opts, json: true });
    const parsed = extractJson<T>(reply);
    if (parsed !== null) return parsed;
  }
  return null;
}
