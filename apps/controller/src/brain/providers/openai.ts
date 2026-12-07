import { postJson, replyTimeout, trimSlash } from "../http.js";
import type { BrainProvider, ChatMessage, CompleteOptions, FetchLike, ProviderSettings } from "../types.js";

/**
 * Any server that speaks the OpenAI chat completions API: OpenAI itself,
 * LM Studio, llama.cpp server, vLLM, OpenRouter, LocalAI and friends.
 * baseUrl should include the version prefix, e.g. https://api.openai.com/v1.
 */
export class OpenAICompatibleProvider implements BrainProvider {
  readonly id = "openai";
  constructor(private s: ProviderSettings, private fetchImpl: FetchLike = fetch) {}

  async complete(messages: ChatMessage[], opts: CompleteOptions = {}): Promise<string> {
    const res = await postJson<{ choices?: { message?: { content?: string } }[] }>(
      this.fetchImpl,
      `${trimSlash(this.s.baseUrl)}/chat/completions`,
      {
        model: this.s.model,
        messages,
        temperature: opts.temperature ?? this.s.temperature,
        ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
        ...(opts.json ? { response_format: { type: "json_object" } } : {}),
      },
      this.s.apiKey ? { authorization: `Bearer ${this.s.apiKey}` } : {},
      opts.signal ?? AbortSignal.timeout(replyTimeout(opts.maxTokens)),
    );
    return res.choices?.[0]?.message?.content ?? "";
  }
}
