import { replyTimeout, trimSlash } from "../http.js";
import type { BrainProvider, ChatMessage, CompleteOptions, FetchLike, ProviderSettings } from "../types.js";

/** Ollama's native chat API. The default, fully local brain. */
export class OllamaProvider implements BrainProvider {
  readonly id = "ollama";
  constructor(private s: ProviderSettings, private fetchImpl: FetchLike = fetch) {}

  async complete(messages: ChatMessage[], opts: CompleteOptions = {}): Promise<string> {
    const url = `${trimSlash(this.s.baseUrl)}/api/chat`;
    // Streamed on purpose: a long reply from a small model on a CPU can take
    // more than five minutes, and Node's fetch gives up if the response
    // headers take that long. Streaming sends them straight away.
    const res = await this.fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: this.s.model,
        messages,
        stream: true,
        // Small reasoning models (Qwen3) think out loud unless told not to.
        think: false,
        ...(opts.json ? { format: "json" } : {}),
        options: {
          temperature: opts.temperature ?? this.s.temperature,
          ...(opts.maxTokens ? { num_predict: opts.maxTokens } : {}),
        },
      }),
      signal: opts.signal ?? AbortSignal.timeout(replyTimeout(opts.maxTokens)),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${url} answered ${res.status}: ${text.slice(0, 300)}`);
    let out = "";
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      const chunk = JSON.parse(line) as { message?: { content?: string }; error?: string };
      if (chunk.error) throw new Error(`${url}: ${chunk.error}`);
      out += chunk.message?.content ?? "";
    }
    return out;
  }
}
