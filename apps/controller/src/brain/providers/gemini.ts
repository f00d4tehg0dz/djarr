import { postJson, replyTimeout, trimSlash } from "../http.js";
import type { BrainProvider, ChatMessage, CompleteOptions, FetchLike, ProviderSettings } from "../types.js";

/** Google Gemini generateContent API. */
export class GeminiProvider implements BrainProvider {
  readonly id = "gemini";
  constructor(private s: ProviderSettings, private fetchImpl: FetchLike = fetch) {}

  async complete(messages: ChatMessage[], opts: CompleteOptions = {}): Promise<string> {
    const system = messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n\n");
    const contents = messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
    const base = trimSlash(this.s.baseUrl || "https://generativelanguage.googleapis.com/v1beta");
    const res = await postJson<{ candidates?: { content?: { parts?: { text?: string }[] } }[] }>(
      this.fetchImpl,
      `${base}/models/${encodeURIComponent(this.s.model)}:generateContent`,
      {
        ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
        contents,
        generationConfig: {
          temperature: opts.temperature ?? this.s.temperature,
          ...(opts.maxTokens ? { maxOutputTokens: opts.maxTokens } : {}),
          ...(opts.json ? { responseMimeType: "application/json" } : {}),
        },
      },
      { "x-goog-api-key": this.s.apiKey },
      opts.signal ?? AbortSignal.timeout(replyTimeout(opts.maxTokens)),
    );
    return (res.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
  }
}
