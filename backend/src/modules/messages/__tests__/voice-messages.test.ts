import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { createTestUser, deleteTestUsers, prisma } from "../../../test/helpers.ts";
import { sendVoiceMessage } from "../voice-messages.service.ts";

const g = globalThis as Record<string, unknown>;
const ids: string[] = [];
afterEach(() => { delete g.__aiOverride; delete g.__ttsOptions; });
afterAll(() => deleteTestUsers(ids));

async function speakAs(currentLevel: string) {
  const user = await createTestUser();
  ids.push(user.id);
  await prisma.learnerProfile.create({ data: { userId: user.id, currentLevel } });
  const chat = await prisma.conversationSession.create({ data: { userId: user.id, mode: "VOICE" }, select: { id: true } });
  await sendVoiceMessage(user.id, chat.id, Buffer.from("audio"), "audio/webm", 3);
  return user.id;
}

describe("the tutor's voice speed", () => {
  it.each([
    ["A1", undefined, true],
    ["A2", false, true],
    ["B2", true, true], // the student asked for slower English
    ["B2", false, false],
    ["B2", undefined, false],
  ] as const)("level %s, tutor says slow=%p → slow %p", async (level, slow, expected) => {
    g.__aiOverride = { slow };
    await speakAs(level);
    expect(g.__ttsOptions).toEqual({ slow: expected });
  });
});

it("remembers what the student said about themselves in a voice message", async () => {
  g.__aiOverride = { memory: ["Wants slow, simple English"] };
  const userId = await speakAs("B2");
  const profile = await prisma.learnerProfile.findUniqueOrThrow({ where: { userId }, select: { aiMemory: true } });
  expect(profile.aiMemory).toEqual(["Wants slow, simple English"]);
});
