import type { Db } from "../db.js";
import { BrainUnavailableError, type BrainProvider, type ChatMessage, type CompleteOptions } from "./types.js";

/** Rough token estimate: about four characters per token across languages we ship. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

const today = () => new Date().toISOString().slice(0, 10);

export function tokensUsedToday(db: Db): number {
  const row = db.prepare("SELECT tokens FROM usage WHERE day = ?").get(today()) as { tokens: number } | undefined;
  return row?.tokens ?? 0;
}

/**
 * Wraps a brain with a daily token cap. Once the cap is hit, calls fail
 * fast and the DJ falls back to templates until the next UTC day, so the
 * music never stops because of a bill.
 */
export class BudgetedBrain implements BrainProvider {
  readonly id: string;
  constructor(private inner: BrainProvider, private db: Db, private dailyBudget: () => number) {
    this.id = inner.id;
  }

  async complete(messages: ChatMessage[], opts?: CompleteOptions): Promise<string> {
    const budget = this.dailyBudget();
    if (budget > 0 && tokensUsedToday(this.db) >= budget) {
      throw new BrainUnavailableError("Daily token budget reached.");
    }
    const reply = await this.inner.complete(messages, opts);
    const used = estimateTokens(messages.map((m) => m.content).join("\n")) + estimateTokens(reply);
    this.db
      .prepare("INSERT INTO usage (day, tokens) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET tokens = tokens + excluded.tokens")
      .run(today(), used);
    return reply;
  }
}
