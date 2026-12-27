import { prisma } from "../../config/database.ts";
import { logger } from "../../config/index.ts";
import type { NewVocabularyWord } from "../ai/ai.types.ts";

// Words the AI tutor finds in a chat become flashcards as soon as the message is saved,
// not when the chat ends (most learners never press End).

/** So one long chat can't bury the learner in flashcards. */
const MAX_WORDS_PER_CHAT = 20;

/**
 * The AI's raw words → clean, unique words with a definition, in chat order. Adding later words
 * never changes the earlier ones, so `chatWords([...before, ...now])` starts with `chatWords(before)`.
 */
export function chatWords(raw: NewVocabularyWord[]): NewVocabularyWord[] {
  // The model's JSON is unvalidated, so anything that isn't text counts as missing.
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const words = new Map<string, NewVocabularyWord>();
  for (const w of raw) {
    if (words.size >= MAX_WORDS_PER_CHAT) break;
    const word = text(w?.word).toLowerCase();
    const definition = text(w?.definition);
    if (word.length > 50 || !/^[a-z\s'-]+$/.test(word) || !definition || words.has(word)) continue;
    words.set(word, {
      word,
      definition,
      partOfSpeech: text(w.partOfSpeech) || undefined,
      example: text(w.example) || undefined,
    });
  }
  return [...words.values()];
}

/** Every word the AI stored on this chat's messages, oldest first. */
async function storedWords(sessionId: string, exceptMessageId: string): Promise<NewVocabularyWord[]> {
  const evaluations = await prisma.messageEvaluation.findMany({
    where: { message: { sessionId }, messageId: { not: exceptMessageId } },
    orderBy: { message: { createdAt: "asc" } },
    select: { newWords: true },
  });
  return evaluations.flatMap((e) => (e.newWords ?? []) as unknown as NewVocabularyWord[]);
}

/**
 * Adds the words the AI found in one saved message to the learner's flashcards. Words this chat
 * already gave are skipped, so one the learner deleted doesn't come back; so are words they
 * already have, which keep their review progress. Never fails the reply.
 */
export async function addChatWords(
  userId: string,
  sessionId: string,
  messageId: string,
  found: NewVocabularyWord[] | undefined,
): Promise<void> {
  if (!found?.length) return;
  try {
    const before = await storedWords(sessionId, messageId);
    const fresh = chatWords([...before, ...found]).slice(chatWords(before).length);
    if (!fresh.length) return;
    await prisma.vocabulary.createMany({
      data: fresh.map((w) => ({ userId, ...w, source: "SESSION" as const })),
      skipDuplicates: true,
    });
  } catch (err) {
    logger.warn("[vocabulary] chat words not added", { userId, sessionId, error: err instanceof Error ? err.message : err });
  }
}
