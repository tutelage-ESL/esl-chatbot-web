import type { Plan } from "@prisma/client";
import { env } from "../../config/env.ts";
import { AppError } from "../../utils/AppError.ts";
import type { AIResponse, ConversationMessage, LearnerContext, ReplyOptions } from "./ai.types.ts";
import { firstWorking, type Attempt } from "./fallback.ts";
import { callGeminiLLM, DEV_FALLBACK_MODEL } from "./providers/gemini.llm.ts";
import { callOpenAILLM } from "./providers/openai.llm.ts";

// Which model answers the learner. The first one that works wins:
//   Development → Gemini Flash-Lite only (Flash on the free key hangs nearly every time, measured 2026-11-19)
//   FREE        → Flash-Lite → OpenAI
//   GOLD        → Flash → Flash-Lite → OpenAI
//   PREMIUM     → OpenAI (GPT-6.1 Terra) → Flash → Flash-Lite
//   Call turns  → Flash-Lite first on every plan: the tutor already spoke, only the scores are used,
//                 and Flash costs 5 times as much for them
// Flash-Lite has its own quota on Google's side, so it can answer when Flash is used up or overloaded.
// OpenAI also covers Google refusing the server's location ("User location is not supported").
export async function generateReply(
  userMessage: string,
  history: ConversationMessage[],
  learner: LearnerContext | null,
  plan: Plan,
  opts: ReplyOptions,
): Promise<AIResponse> {
  const flash: Attempt<AIResponse> = {
    provider: "gemini-flash",
    run: () => callGeminiLLM(userMessage, history, learner, plan, false, undefined, opts),
  };
  const lite: Attempt<AIResponse> = {
    provider: "gemini-flash-lite",
    run: () => callGeminiLLM(userMessage, history, learner, plan, false, DEV_FALLBACK_MODEL, opts),
  };
  const isDev = env.NODE_ENV === "development";
  const gemini = !env.GEMINI_API_KEY ? [] : isDev || plan === "FREE" ? [lite] : [flash, lite];
  const openai: Attempt<AIResponse>[] =
    env.OPENAI_API_KEY && !isDev
      ? [{ provider: "openai", run: () => callOpenAILLM(userMessage, history, learner, opts) }]
      : [];

  const scoresOnly = opts.tutorReply !== undefined;
  const attempts =
    scoresOnly ? [...gemini.toReversed(), ...openai] : plan === "PREMIUM" ? [...openai, ...gemini] : [...gemini, ...openai];
  if (attempts.length === 0) return heuristicResponse(userMessage);

  const reply = await firstWorking("AI", attempts);
  // The real reasons are in the logs; the learner gets a plain sentence, never a provider's error.
  if (!reply) throw new AppError("The AI tutor is busy right now. Please try again in a moment.", 503);
  return reply;
}

// Heuristic fallback — used when no AI API key is configured (e.g. first-time local setup)
function heuristicResponse(userMessage: string): AIResponse {
  const words = userMessage.split(/\s+/).filter(Boolean);
  const wordCount = words.length;
  const hasCapitalStart = /^[A-Z]/.test(userMessage);
  const hasEndPunctuation = /[.!?]$/.test(userMessage);
  const avgWordLength =
    userMessage.replace(/[^a-zA-Z\s]/g, "").split(/\s+/).reduce((s, w) => s + w.length, 0) /
    Math.max(wordCount, 1);

  let grammarScore = 70;
  if (hasCapitalStart) grammarScore += 10;
  if (hasEndPunctuation) grammarScore += 10;
  if (wordCount > 5) grammarScore += 5;
  grammarScore = Math.min(grammarScore, 95);

  const vocabScore = Math.min(40 + avgWordLength * 8, 95);
  const fluencyScore = Math.min(50 + wordCount * 2, 95);
  const overallScore = Math.round(grammarScore * 0.35 + vocabScore * 0.35 + fluencyScore * 0.3);

  const cefrLevel =
    overallScore >= 90 ? "C2" :
    overallScore >= 80 ? "C1" :
    overallScore >= 70 ? "B2" :
    overallScore >= 60 ? "B1" :
    overallScore >= 45 ? "A2" : "A1";

  const vocabLevel =
    avgWordLength >= 7 ? "B2" : avgWordLength >= 5 ? "B1" : avgWordLength >= 4 ? "A2" : "A1";

  return {
    reply: `<p>[AI Placeholder] Your message was received. Set GEMINI_API_KEY to get real tutoring responses.</p>`,
    evaluation: {
      grammarScore,
      grammarErrors: hasCapitalStart && hasEndPunctuation
        ? []
        : [
            ...(!hasCapitalStart ? [{ error: "Sentence does not start with a capital letter", correction: userMessage.charAt(0).toUpperCase() + userMessage.slice(1), rule: "capitalization", severity: "minor" as const }] : []),
            ...(!hasEndPunctuation ? [{ error: "Missing end punctuation", correction: userMessage + ".", rule: "punctuation", severity: "minor" as const }] : []),
          ],
      vocabularyScore: Math.round(vocabScore),
      vocabularyLevel: vocabLevel,
      fluencyScore,
      overallScore,
      detectedCefrLevel: cefrLevel,
      corrections: [],
      feedback: overallScore >= 80
        ? "Excellent work! Your message is well-structured."
        : "Good effort! Keep practicing to improve your fluency.",
      newWords: [],
    },
  };
}
