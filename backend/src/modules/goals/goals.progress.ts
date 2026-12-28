import type { GoalStatus, GoalType } from "@prisma/client";
import { prisma } from "../../config/database.ts";
import { learnerDay, safeTimezone } from "../../utils/learnerDay.ts";

// A goal's progress is counted from what the student really did since it was set, so nobody
// types it in: VOCABULARY = different words reviewed, SPEAKING = minutes of their own voice,
// CONVERSATION = chats and calls with a message in them, STUDY_TIME = practice minutes.
// GRAMMAR has nothing to count, so it keeps the stored value and `current` is null.

interface CountableGoal {
  userId: string;
  type: GoalType;
  status: GoalStatus;
  target: number;
  progress: number;
  startDate: Date;
}

const COUNTED: GoalType[] = ["VOCABULARY", "SPEAKING", "CONVERSATION", "STUDY_TIME"];
const isCounted = (g: CountableGoal) => (g.status === "ACTIVE" || g.status === "PAUSED") && COUNTED.includes(g.type);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** The same goals with `progress` (0–100) counted now, and `current` = how much of `target` is done. */
export async function withProgress<T extends CountableGoal>(goals: T[]): Promise<(T & { current: number | null })[]> {
  const open = goals.filter(isCounted);
  const since = new Date(Math.min(...open.map((g) => g.startDate.getTime())));
  const usersWith = (type: GoalType) => ({ in: [...new Set(open.filter((g) => g.type === type).map((g) => g.userId))] });
  const has = (type: GoalType) => open.some((g) => g.type === type);

  const [words, speech, chats, days, zones] = await Promise.all([
    has("VOCABULARY") ? prisma.vocabulary.findMany({
      where: { userId: usersWith("VOCABULARY"), lastPracticed: { gte: since } },
      select: { userId: true, lastPracticed: true },
    }) : [],
    has("SPEAKING") ? prisma.message.findMany({
      where: { userId: usersWith("SPEAKING"), role: "USER", type: "VOICE", createdAt: { gte: since } },
      select: { userId: true, createdAt: true, audioDurationSec: true },
    }) : [],
    has("CONVERSATION") ? prisma.conversationSession.findMany({
      where: { userId: usersWith("CONVERSATION"), messageCount: { gt: 0 }, startedAt: { gte: since } },
      select: { userId: true, startedAt: true },
    }) : [],
    has("STUDY_TIME") ? prisma.progress.findMany({
      // A little earlier than `since`: the learner's calendar day can start before it
      where: { userId: usersWith("STUDY_TIME"), date: { gte: new Date(since.getTime() - 2 * 86_400_000) } },
      select: { userId: true, date: true, studyMinutes: true },
    }) : [],
    has("STUDY_TIME") ? prisma.learnerProfile.findMany({
      where: { userId: usersWith("STUDY_TIME") },
      select: { userId: true, timezone: true },
    }) : [],
  ]);
  const zoneOf = new Map(zones.map((z) => [z.userId, z.timezone]));

  const amount = (g: T): number => {
    const mine = <R extends { userId: string }>(rows: R[]) => rows.filter((r) => r.userId === g.userId);
    switch (g.type) {
      case "VOCABULARY":
        return mine(words).filter((w) => w.lastPracticed! >= g.startDate).length;
      case "SPEAKING":
        return sum(mine(speech).filter((m) => m.createdAt >= g.startDate).map((m) => m.audioDurationSec ?? 0)) / 60;
      case "CONVERSATION":
        return mine(chats).filter((c) => c.startedAt >= g.startDate).length;
      default: {
        // Practice minutes are kept per day, so the day the goal was set counts in full
        const first = learnerDay(safeTimezone(zoneOf.get(g.userId)), g.startDate);
        return sum(mine(days).filter((d) => d.date >= first).map((d) => d.studyMinutes));
      }
    }
  };

  return goals.map((g) => {
    if (!isCounted(g)) return { ...g, current: null };
    const done = amount(g);
    // Rounded down, so 100% always means the target was really reached
    return { ...g, current: Math.floor(done), progress: Math.min(100, Math.floor((done / g.target) * 100)) };
  });
}
