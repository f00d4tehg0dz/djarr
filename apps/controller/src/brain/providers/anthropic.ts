import { postJson, replyTimeout, trimSlash } from "../http.js";
import type { BrainProvider, ChatMessage, CompleteOptions, FetchLike, ProviderSettings } from "../types.js";

/** Anthropic Messages API. */
export class AnthropicProvider implements BrainProvider {
  readonly id = "anthropic";
  constructor(private s: ProviderSettings, private fetchImpl: FetchLike = fetch) {}

  async complete(messages: ChatMessage[], opts: CompleteOptions = {}): Promise<string> {
    const system = messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const turns = messages.filter((m) => m.role !== "system");
    const base = trimSlash(this.s.baseUrl || "https://api.anthropic.com");
    const res = await postJson<{ content?: { type: string; text?: string }[] }>(
      this.fetchImpl,
      `${base}/v1/messages`,
      {
        model: this.s.model,
        max_tokens: opts.maxTokens ?? 600,
        temperature: Math.min(opts.temperature ?? this.s.temperature, 1),
        system: opts.json ? `${system}\n\nReply with a single JSON object and nothing else.` : system,
        messages: turns,
      },
      { "x-api-key": this.s.apiKey, "anthropic-version": "2023-06-01" },
      opts.signal ?? AbortSignal.timeout(replyTimeout(opts.maxTokens)),
    );
    return (res.content ?? [])
      .filter((b) => b.type === "text")
      .map((b) => b.text ?? "")
      .join("");
  }
}
