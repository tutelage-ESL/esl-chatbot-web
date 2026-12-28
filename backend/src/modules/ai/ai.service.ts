import { sanitizeAiReply, htmlToPlainText } from "../../utils/aiReplyFormat.ts";
import type { AIResponse, ConversationMessage, LearnerContext, MessageEvaluationResult, ReplyOptions } from "./ai.types.ts";
import type { Plan } from "@prisma/client";
import { generateReply } from "./llm.ts";

// The AI entry point for the rest of the app. Which provider does the work is decided in
// llm.ts (replies), tts.ts (the tutor's voice) and stt.ts (the learner's recordings).
export { generateTTS } from "./tts.ts";
export { transcribeAudio } from "./stt.ts";

export async function generateAIResponse(
  userMessage: string,
  conversationHistory: ConversationMessage[],
  learner: LearnerContext | null,
  plan: Plan,
  opts: ReplyOptions = {},
): Promise<AIResponse> {
  const result = await generateReply(userMessage, conversationHistory, learner, plan, opts);
  // The LLM's JSON is unvalidated — sanitize once here so every caller gets it
  // for free (see sanitizeAiReply for the rationale). The evaluation's text
  // fields are rendered with escaped interpolation (coach pane, vocab deck), so
  // any HTML the model bleeds into them must be stripped to plain text.
  return {
    ...result,
    reply: sanitizeAiReply(result.reply),
    evaluation: cleanEvaluation(result.evaluation),
  };
}

// Strip HTML from every model-authored text field of the evaluation. The prompt
// trains the model to emit tags in `reply`, and that formatting habit bleeds
// into feedback/corrections; these fields must stay plain text.
function cleanEvaluation(evaluation: MessageEvaluationResult): MessageEvaluationResult {
  const text = (v: string): string => (typeof v === "string" ? htmlToPlainText(v) : v);
  return {
    ...evaluation,
    feedback: text(evaluation.feedback ?? ""),
    grammarErrors: (evaluation.grammarErrors ?? []).map((g) => ({
      ...g,
      error: text(g.error),
      correction: text(g.correction),
      rule: text(g.rule),
    })),
    corrections: (evaluation.corrections ?? []).map((c) => ({
      ...c,
      original: text(c.original),
      corrected: text(c.corrected),
      explanation: text(c.explanation),
    })),
    newWords: (evaluation.newWords ?? []).map((w) => ({
      ...w,
      word: text(w.word),
      definition: text(w.definition),
      partOfSpeech: w.partOfSpeech ? text(w.partOfSpeech) : w.partOfSpeech,
      example: w.example ? text(w.example) : w.example,
    })),
  };
}
