import type { Prisma, Role } from "@prisma/client";
import { prisma } from "../../config/database.ts";
import { AppError } from "../../utils/AppError.ts";
import { deleteCache, cacheKeys } from "../../config/cache.ts";
import { createNotification } from "../notifications/notifications.service.ts";
import type { VocabularyItem, VocabularyStats, ReviewResult } from "./vocabulary.types.ts";
import type { NewVocabularyWord } from "../ai/ai.types.ts";
import type {
  addVocabularySchema,
  updateVocabularySchema,
  listVocabularyQuerySchema,
} from "./vocabulary.schema.ts";
import type { z } from "zod";

const VOCAB_SELECT = {
  id: true,
  userId: true,
  word: true,
  definition: true,
  pronunciation: true,
  example: true,
  partOfSpeech: true,
  difficulty: true,
  category: true,
  source: true,
  srsInterval: true,
  srsDue: true,
  srsEase: true,
  reviewCount: true,
  correctCount: true,
  incorrectCount: true,
  masteryLevel: true,
  lastPracticed: true,
  assignedByTutorId: true,
  assignedByTutor: {
    select: { id: true, displayName: true, role: true },
  },
  listId: true,
  list: { select: { id: true, title: true } },
  createdAt: true,
  updatedAt: true,
} as const;

// ── SM-2 algorithm ────────────────────────────────────────────
// quality 0-5: 0-2 = wrong, 3-5 = correct.
// Updates ease factor, interval, and derives masteryLevel from interval.

function computeMasteryLevel(interval: number): number {
  if (interval <= 1) return 1;
  if (interval <= 3) return 2;
  if (interval <= 7) return 3;
  if (interval <= 21) return 4;
  return 5;
}

function sm2(
  quality: number,
  prevInterval: number,
  prevEase: number,
  reviewCount: number,
): { interval: number; ease: number } {
  let ease = prevEase + 0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02);
  ease = Math.max(1.3, Math.min(2.5, ease));

  let interval: number;
  if (quality < 3) {
    interval = 1;
  } else if (reviewCount === 0) {
    interval = 1;
  } else if (reviewCount === 1) {
    interval = 6;
  } else {
    interval = Math.max(1, Math.round(prevInterval * prevEase));
  }

  return { interval, ease };
}

// ── Words from a conversation ─────────────────────────────
// The AI picks up to 3 words per message (prompt.ts); they become flashcards right away.

const MAX_WORDS_PER_MESSAGE = 3;
const MAX_WORDS_PER_SESSION = 20;

/** The AI's picks, validated and without repeats. */
export function cleanChatWords(rawWords: NewVocabularyWord[], max = MAX_WORDS_PER_SESSION): NewVocabularyWord[] {
  const seen = new Set<string>();
  const valid: NewVocabularyWord[] = [];

  // The model's JSON is unvalidated, so anything that isn't text counts as missing.
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  for (const w of rawWords) {
    const word = text(w?.word).toLowerCase();
    if (!word || word.length > 50 || !/^[a-zA-Z\s'-]+$/.test(word)) continue;
    if (!text(w.definition)) continue;
    if (seen.has(word)) continue;
    seen.add(word);
    valid.push({
      word,
      definition: text(w.definition),
      partOfSpeech: text(w.partOfSpeech) || undefined,
      example: text(w.example) || undefined,
    });
    if (valid.length >= max) break;
  }

  return valid;
}

/** The words this chat's other messages already gave. */
async function wordsGivenBefore(sessionId: string, messageId: string): Promise<Set<string>> {
  const earlier = await prisma.messageEvaluation.findMany({
    where: { message: { sessionId }, messageId: { not: messageId } },
    select: { newWords: true },
  });
  const picks = earlier.flatMap((e) => cleanChatWords((e.newWords ?? []) as unknown as NewVocabularyWord[], MAX_WORDS_PER_MESSAGE));
  return new Set(picks.map((w) => w.word));
}

/**
 * Adds one message's words to the learner's flashcards, at most 20 per conversation, and
 * returns the words that were really new. Words they already have keep their review state,
 * and a word they deleted doesn't come back in the same chat.
 * Never throws: the message itself is already saved.
 */
export async function saveChatWords(
  userId: string,
  sessionId: string,
  messageId: string,
  rawWords: NewVocabularyWord[] | undefined,
): Promise<string[]> {
  const picks = cleanChatWords(rawWords ?? [], MAX_WORDS_PER_MESSAGE);
  if (!picks.length) return [];
  try {
    const before = await wordsGivenBefore(sessionId, messageId);
    const words = picks.filter((w) => !before.has(w.word));
    if (!words.length) return [];
    const session = await prisma.conversationSession.findUniqueOrThrow({ where: { id: sessionId }, select: { startedAt: true } });
    const already = await prisma.vocabulary.count({
      where: { userId, source: "SESSION", createdAt: { gte: session.startedAt } },
    });
    const room = MAX_WORDS_PER_SESSION - already;
    if (room <= 0) return [];
    const added = await prisma.vocabulary.createManyAndReturn({
      data: words.slice(0, room).map((w) => ({
        userId,
        word: w.word,
        definition: w.definition,
        partOfSpeech: w.partOfSpeech ?? null,
        example: w.example ?? null,
        source: "SESSION" as const,
      })),
      skipDuplicates: true,
      select: { word: true },
    });
    if (added.length) await deleteCache(cacheKeys.dashboard(userId));
    return added.map((w) => w.word);
  } catch (err) {
    console.error("[vocabulary] Could not save the words of a message:", err instanceof Error ? err.message : err);
    return [];
  }
}

// ── Vocabulary stats ──────────────────────────────────────────

export async function getVocabularyStats(userId: string): Promise<VocabularyStats> {
  const now = new Date();
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

  const [total, dueToday, learnedThisWeek, byLevel] = await Promise.all([
    prisma.vocabulary.count({ where: { userId } }),
    prisma.vocabulary.count({ where: { userId, srsDue: { lte: now } } }),
    prisma.vocabulary.count({ where: { userId, createdAt: { gte: weekAgo } } }),
    prisma.vocabulary.groupBy({
      by: ["masteryLevel"],
      where: { userId },
      _count: { _all: true },
    }),
  ]);

  const levelMap = new Map(byLevel.map((r) => [r.masteryLevel, (r._count as { _all: number })._all]));

  return {
    total,
    dueToday,
    learnedThisWeek,
    byMasteryLevel: {
      new: levelMap.get(0) ?? 0,
      seen: levelMap.get(1) ?? 0,
      learning: levelMap.get(2) ?? 0,
      familiar: levelMap.get(3) ?? 0,
      proficient: levelMap.get(4) ?? 0,
      mastered: levelMap.get(5) ?? 0,
    },
  };
}

// ── List vocabulary ───────────────────────────────────────────

export async function listVocabulary(
  userId: string,
  query: z.infer<typeof listVocabularyQuerySchema>,
): Promise<{ items: VocabularyItem[]; total: number }> {
  const where: Prisma.VocabularyWhereInput = { userId };

  if (query.due === "true") where.srsDue = { lte: new Date() };
  if (query.due === "false") where.srsDue = { gt: new Date() };
  if (query.source) where.source = query.source;
  if (query.listId) where.listId = query.listId;
  if (query.category) where.category = { contains: query.category, mode: "insensitive" };
  if (query.search) {
    where.OR = [
      { word: { contains: query.search, mode: "insensitive" } },
      { definition: { contains: query.search, mode: "insensitive" } },
    ];
  }

  const skip = (query.page - 1) * query.limit;
  const [items, total] = await prisma.$transaction([
    prisma.vocabulary.findMany({
      where,
      select: VOCAB_SELECT,
      orderBy: { srsDue: "asc" },
      skip,
      take: query.limit,
    }),
    prisma.vocabulary.count({ where }),
  ]);

  return { items, total };
}

// ── Get due cards for SRS review ──────────────────────────────

export async function getDueCards(userId: string): Promise<VocabularyItem[]> {
  const items = await prisma.vocabulary.findMany({
    where: { userId, srsDue: { lte: new Date() } },
    select: VOCAB_SELECT,
    orderBy: { srsDue: "asc" },
    take: 50,
  });
  return items;
}

// ── Add word ──────────────────────────────────────────────────

/**
 * Add a word to a vocabulary list.
 *
 * Self-add (no `assignedToUserId`): staff only. Students don't add words themselves:
 * their words come from their teacher (ASSIGNED) or the AI tutor (SESSION).
 *
 * Assign (`assignedToUserId` set, caller is TUTOR/ADMIN): the word is added to the
 * target student's list as `ASSIGNED` with `assignedByTutorId` set to the caller, and
 * a `VOCABULARY_ASSIGNED` notification is fired. Mirrors the goal-assignment guard:
 *  - STUDENT callers cannot assign (403)
 *  - TUTOR callers must share a class with the student as TUTOR (404 otherwise)
 *  - ADMIN callers are unrestricted
 */
export async function addVocabulary(
  callerId: string,
  callerRole: Role,
  input: z.infer<typeof addVocabularySchema>,
): Promise<VocabularyItem> {
  // Resolve target user and source/assignment metadata
  const userId = input.assignedToUserId ?? callerId;
  const source = input.assignedToUserId ? "ASSIGNED" as const : "MANUAL" as const;

  if (!input.assignedToUserId && callerRole === "STUDENT") {
    throw new AppError("Words are added by your teacher or the AI tutor.", 403);
  }

  if (input.assignedToUserId) {
    // Students cannot assign vocabulary to others
    if (callerRole === "STUDENT") {
      throw new AppError("Students cannot assign vocabulary", 403);
    }
    // TUTORs must share a class with the target student
    if (callerRole === "TUTOR") {
      const membership = await prisma.classUser.findFirst({
        where: {
          userId: input.assignedToUserId,
          role: "STUDENT",
          class: { users: { some: { userId: callerId, role: "TUTOR" } } },
        },
      });
      if (!membership) throw new AppError("Student not found in your classes", 404);
    }
    // ADMIN is unrestricted
  }

  const assignedByTutorId = input.assignedToUserId ? (callerRole === "TUTOR" ? callerId : null) : null;
  let item: VocabularyItem;
  try {
    item = await prisma.vocabulary.create({
      data: {
        userId,
        word: input.word.toLowerCase(),
        definition: input.definition,
        pronunciation: input.pronunciation ?? null,
        example: input.example ?? null,
        partOfSpeech: input.partOfSpeech ?? null,
        difficulty: input.difficulty,
        category: input.category ?? null,
        source,
        assignedByTutorId,
      },
      select: VOCAB_SELECT,
    }) as VocabularyItem;
  } catch (err) {
    const e = err as { code?: string };
    if (e.code === "P2002") {
      const who = source === "ASSIGNED" ? "the student's" : "your";
      throw new AppError(`"${input.word}" is already in ${who} vocabulary list`, 409);
    }
    throw err;
  }

  // Fire notification when a tutor/admin assigns to a student
  if (input.assignedToUserId && userId !== callerId) {
    createNotification(
      userId,
      "VOCABULARY_ASSIGNED",
      `Your teacher gave you a new word: "${input.word.toLowerCase()}"`,
      { vocabularyId: item.id },
    ).catch(() => {});
  }

  await deleteCache(cacheKeys.dashboard(userId));
  return item;
}

// ── Get by ID ─────────────────────────────────────────────────

export async function getVocabularyById(id: string, userId: string): Promise<VocabularyItem> {
  const item = await prisma.vocabulary.findUnique({
    where: { id },
    select: VOCAB_SELECT,
  });
  if (!item || item.userId !== userId) throw new AppError("Vocabulary item not found", 404);
  return item;
}

// ── Update ────────────────────────────────────────────────────

export async function updateVocabulary(
  id: string,
  userId: string,
  input: z.infer<typeof updateVocabularySchema>,
): Promise<VocabularyItem> {
  const existing = await prisma.vocabulary.findUnique({ where: { id }, select: { userId: true } });
  if (!existing || existing.userId !== userId) throw new AppError("Vocabulary item not found", 404);

  const item = await prisma.vocabulary.update({
    where: { id },
    data: {
      ...(input.definition !== undefined && { definition: input.definition }),
      ...(input.pronunciation !== undefined && { pronunciation: input.pronunciation }),
      ...(input.example !== undefined && { example: input.example }),
      ...(input.partOfSpeech !== undefined && { partOfSpeech: input.partOfSpeech }),
      ...(input.difficulty !== undefined && { difficulty: input.difficulty }),
      ...(input.category !== undefined && { category: input.category }),
    },
    select: VOCAB_SELECT,
  });
  return item;
}

// ── Delete ────────────────────────────────────────────────────

export async function deleteVocabulary(id: string, userId: string, callerRole: Role): Promise<void> {
  const existing = await prisma.vocabulary.findUnique({ where: { id }, select: { userId: true, source: true } });
  if (!existing || existing.userId !== userId) throw new AppError("Vocabulary item not found", 404);
  // A teacher's assignment stays until the teacher changes it; AI-picked words can go.
  if (callerRole === "STUDENT" && existing.source === "ASSIGNED") {
    throw new AppError("Words from your teacher can't be removed.", 403);
  }
  await prisma.vocabulary.delete({ where: { id } });
  await deleteCache(cacheKeys.dashboard(userId));
}

// ── SRS review ────────────────────────────────────────────────

export async function reviewVocabulary(
  id: string,
  userId: string,
  quality: number,
): Promise<ReviewResult> {
  const existing = await prisma.vocabulary.findUnique({
    where: { id },
    select: {
      userId: true,
      srsInterval: true,
      srsEase: true,
      reviewCount: true,
      correctCount: true,
      incorrectCount: true,
    },
  });
  if (!existing || existing.userId !== userId) throw new AppError("Vocabulary item not found", 404);

  const { interval, ease } = sm2(
    quality,
    existing.srsInterval,
    existing.srsEase,
    existing.reviewCount,
  );

  const now = new Date();
  const nextDue = new Date(now.getTime() + interval * 24 * 60 * 60 * 1000);
  const isCorrect = quality >= 3;

  const updated = await prisma.vocabulary.update({
    where: { id },
    data: {
      srsInterval: interval,
      srsEase: ease,
      srsDue: nextDue,
      reviewCount: { increment: 1 },
      correctCount: isCorrect ? { increment: 1 } : undefined,
      incorrectCount: !isCorrect ? { increment: 1 } : undefined,
      masteryLevel: computeMasteryLevel(interval),
      lastPracticed: now,
    },
    select: {
      id: true,
      word: true,
      srsInterval: true,
      srsDue: true,
      srsEase: true,
      masteryLevel: true,
      reviewCount: true,
      correctCount: true,
      incorrectCount: true,
      lastPracticed: true,
    },
  });

  // Increment today's progress vocabularyPracticed counter
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  await prisma.progress.upsert({
    where: { userId_date: { userId, date: today } },
    create: { userId, date: today, vocabularyPracticed: 1 },
    update: { vocabularyPracticed: { increment: 1 } },
  });

  // dueVocabCount and totalWords in the dashboard are now stale
  await deleteCache(cacheKeys.dashboard(userId));

  return updated as ReviewResult;
}
