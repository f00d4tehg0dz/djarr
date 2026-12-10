import { postJson, replyTimeout, trimSlash } from "../http.js";
import type { BrainProvider, ChatMessage, CompleteOptions, FetchLike, ProviderSettings } from "../types.js";

interface MessagesReply {
  content?: { type: string; text?: string }[];
  stop_reason?: string | null;
}

/**
 * Newer Claude models (Opus/Sonnet/Haiku 4.7 and up, 5.x, Fable) always think
 * before they answer and refuse temperature/top_p with a 400. For those we
 * leave sampling out, ask for low effort (a radio link isn't a maths proof)
 * and give the thinking some room on top of the words we actually want.
 */
export function isThinkingClaude(model: string): boolean {
  return /claude-(opus|sonnet|haiku)-(4-([7-9]|\d\d)|[5-9])|fable|mythos/i.test(model);
}

const THINKING_ROOM = 2048;

export class AnthropicProvider implements BrainProvider {
  readonly id = "anthropic";
  constructor(private s: ProviderSettings, private fetchImpl: FetchLike = fetch) {}

  async complete(messages: ChatMessage[], opts: CompleteOptions = {}): Promise<string> {
    const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    const turns = messages.filter((m) => m.role !== "system");
    const base = trimSlash(this.s.baseUrl || "https://api.anthropic.com");
    const thinking = isThinkingClaude(this.s.model);
    const wanted = opts.maxTokens ?? 600;
    const maxTokens = thinking ? wanted + THINKING_ROOM : wanted;
    const body: Record<string, unknown> = {
      model: this.s.model,
      max_tokens: maxTokens,
      system: opts.json ? `${system}\n\nReply with a single JSON object and nothing else.` : system,
      messages: turns,
    };
    if (thinking) body.output_config = { effort: "low" };
    else body.temperature = Math.min(opts.temperature ?? this.s.temperature, 1);

    const headers = { "x-api-key": this.s.apiKey, "anthropic-version": "2023-06-01" };
    const signal = opts.signal ?? AbortSignal.timeout(replyTimeout(maxTokens));
    const url = `${base}/v1/messages`;
    let res: MessagesReply;
    try {
      res = await postJson<MessagesReply>(this.fetchImpl, url, body, headers, signal);
    } catch (err) {
      // A model we don't know yet may still refuse sampling settings or
      // effort. Drop whatever it complained about and try once more.
      const msg = (err as Error).message;
      if (!/answered 400/.test(msg) || !/temperature|top_p|output_config|effort/i.test(msg)) throw friendly(err as Error);
      delete body.temperature;
      delete body.output_config;
      res = await postJson<MessagesReply>(this.fetchImpl, url, body, headers, signal).catch((e: Error) => {
        throw friendly(e);
      });
    }
    const text = (res.content ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
    if (res.stop_reason === "refusal") throw new Error("Claude declined to answer this one (refusal).");
    if (!text.trim() && res.stop_reason === "max_tokens") {
      throw new Error("Claude ran out of tokens before it said anything. Try again, or pick a smaller model.");
    }
    return text;
  }
}

/** Turn Anthropic's JSON error body into one readable line. */
function friendly(err: Error): Error {
  const m = /answered (\d+): (.*)$/s.exec(err.message);
  if (!m) return err;
  let detail = m[2]!;
  try {
    const parsed = JSON.parse(detail) as { error?: { message?: string } };
    if (parsed.error?.message) detail = parsed.error.message;
  } catch {
    /* not JSON, keep the raw text */
  }
  const status = Number(m[1]);
  const hint =
    status === 401 ? " Check the API key." :
    status === 404 ? " Check the model name." :
    status === 429 ? " You're being rate limited or out of credit." :
    "";
  return new Error(`Anthropic answered ${status}: ${detail}${hint}`);
}
