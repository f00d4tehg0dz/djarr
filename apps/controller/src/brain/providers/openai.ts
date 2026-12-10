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
    type Reply = { choices?: { message?: { content?: string } }[] };
    const url = `${trimSlash(this.s.baseUrl)}/chat/completions`;
    const headers: Record<string, string> = this.s.apiKey ? { authorization: `Bearer ${this.s.apiKey}` } : {};
    const signal = opts.signal ?? AbortSignal.timeout(replyTimeout(opts.maxTokens));
    const body: Record<string, unknown> = {
      model: this.s.model,
      messages,
      temperature: opts.temperature ?? this.s.temperature,
      ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
      ...(opts.json ? { response_format: { type: "json_object" } } : {}),
    };
    let res: Reply;
    try {
      res = await postJson<Reply>(this.fetchImpl, url, body, headers, signal);
    } catch (err) {
      // Reasoning models on OpenAI refuse a custom temperature and want
      // max_completion_tokens. Adjust whatever it complained about once.
      const msg = (err as Error).message;
      if (!/answered 400/.test(msg) || !/temperature|max_tokens/.test(msg)) throw err;
      if (/temperature/.test(msg)) delete body.temperature;
      if (/max_tokens/.test(msg) && body.max_tokens) {
        body.max_completion_tokens = body.max_tokens;
        delete body.max_tokens;
      }
      res = await postJson<Reply>(this.fetchImpl, url, body, headers, signal);
    }
    return res.choices?.[0]?.message?.content ?? "";
  }
}
