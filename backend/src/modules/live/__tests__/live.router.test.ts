import { afterAll, describe, expect, it } from "bun:test";
import { app, request, prisma, createTestUser, deleteTestUsers } from "../../../test/helpers.ts";

const userIds: string[] = [];

afterAll(async () => {
  delete (globalThis as Record<string, unknown>).__aiNewWords;
  delete (globalThis as Record<string, unknown>).__aiEasy;
  await deleteTestUsers(userIds);
  await prisma.$disconnect();
});

describe("POST /api/v1/live/calls/:sessionId/turns", () => {
  it("puts the new words of a call in the flashcards during the call", async () => {
    const user = await createTestUser({ plan: "FREE", status: "ACTIVE" });
    userIds.push(user.id);
    const session = await prisma.conversationSession.create({ data: { userId: user.id, mode: "VOICE" }, select: { id: true } });
    (globalThis as Record<string, unknown>).__aiNewWords = [{ word: "umbrella", definition: "keeps the rain off you" }];

    const res = await request(app)
      .post(`/api/v1/live/calls/${session.id}/turns`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({ user: "It is raining today", tutor: "Then take an umbrella with you!" });

    expect(res.status).toBeLessThan(300);
    const deck = await prisma.vocabulary.findMany({ where: { userId: user.id }, select: { word: true, source: true } });
    expect(deck).toEqual([{ word: "umbrella", source: "SESSION" }]);
  });

  it("tells the browser to slow the voice once the student asks for it, and for beginners always", async () => {
    const user = await createTestUser({ plan: "GOLD", status: "ACTIVE" });
    userIds.push(user.id);
    await prisma.learnerProfile.upsert({ where: { userId: user.id }, create: { userId: user.id, currentLevel: "B2" }, update: { currentLevel: "B2" } });
    const session = await prisma.conversationSession.create({ data: { userId: user.id, mode: "VOICE" }, select: { id: true } });
    const slowAfter = async (easy: boolean) => {
      (globalThis as Record<string, unknown>).__aiEasy = easy;
      const res = await request(app)
        .post(`/api/v1/live/calls/${session.id}/turns`)
        .set("Authorization", `Bearer ${user.token}`)
        .send({ user: "Please speak slowly", tutor: "Of course!" });
      return res.body.data.slow;
    };
    expect(await slowAfter(false)).toBe(false);
    expect(await slowAfter(true)).toBe(true);
    await prisma.learnerProfile.update({ where: { userId: user.id }, data: { currentLevel: "A1" } });
    expect(await slowAfter(false)).toBe(true);
  });
});
