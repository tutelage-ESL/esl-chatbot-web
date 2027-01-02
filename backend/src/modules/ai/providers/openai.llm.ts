import OpenAI from "openai";
import { env } from "../../../config/env.ts";
import { buildSystemPrompt } from "./prompt.ts";
import type { AIResponse, ConversationMessage, LearnerContext, ReplyOptions } from "../ai.types.ts";

// PREMIUM first, the last backup on FREE and GOLD. OpenAI shut gpt-5-mini down on 2026-12-11 and
// names this as its successor ($1 in / $5 out per 1M tokens). Before changing it, check which
// `reasoning_effort` values the new model accepts: a wrong one fails every call.
const PREMIUM_MODEL = "gpt-6.1-terra";

export async function callOpenAILLM(
  userMessage: string,
  conversationHistory: ConversationMessage[],
  learner: LearnerContext | null,
  opts: ReplyOptions = {},
): Promise<AIResponse> {
  if (!env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY is not configured");
  }

  const client = new OpenAI({ apiKey: env.OPENAI_API_KEY });

  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
    { role: "system", content: buildSystemPrompt(learner, opts) },
    ...conversationHistory.map((m) => ({
      role: (m.role === "USER" ? "user" : "assistant") as "user" | "assistant",
      content: m.content,
    })),
    { role: "user", content: userMessage },
  ];

  // TODO: add prompt caching for system message (75–90% token discount on repeated calls)
  // This is a REASONING model, so the classic chat params don't all apply:
  //   • `temperature`/`top_p` — omit them, most reasoning models reject them (400).
  //   • use `max_completion_tokens`, NOT `max_tokens` (400 otherwise).
  //   • reasoning tokens are spent from that budget BEFORE any visible output, so
  //     the cap must be generous or the JSON reply comes back empty/truncated.
  //   • `reasoning_effort: "none"` — this is a latency-sensitive chat turn, and
  //     scoring a sentence against a fixed rubric needs no deliberation, so the reply
  //     starts sooner and costs less than "low" (this model has no "minimal").
  //     Raise it only if reply quality visibly regresses.
  const completion = await client.chat.completions.create({
    model: PREMIUM_MODEL,
    messages,
    response_format: { type: "json_object" },
    reasoning_effort: "none",
    max_completion_tokens: 4000,
  });

  const raw = completion.choices[0]?.message?.content;
  if (!raw) {
    throw new Error("OpenAI returned empty response");
  }

  let parsed: AIResponse;
  try {
    parsed = JSON.parse(raw) as AIResponse;
  } catch {
    throw new Error(`OpenAI returned invalid JSON: ${raw.slice(0, 200)}`);
  }

  if (!parsed.reply || !parsed.evaluation) {
    throw new Error("OpenAI response missing required fields");
  }

  return parsed;
}
