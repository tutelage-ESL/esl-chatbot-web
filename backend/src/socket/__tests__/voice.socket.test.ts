import { afterAll, expect, it, spyOn } from "bun:test";
import { prisma, createTestUser, deleteTestUsers } from "../../test/helpers.ts";
import { r2 } from "../../config/r2.ts";
import { initVoiceHandlers } from "../voice.socket.ts";

// The Speaking goal counts minutes from `audioDurationSec`, so a recording sent over the
// socket must be saved with its length, not counting the time spent listening back to it.

const upload = r2 && spyOn(r2, "send").mockImplementation((async () => ({})) as never); // never the real bucket
const userIds: string[] = [];

afterAll(async () => {
  upload?.mockRestore();
  await deleteTestUsers(userIds);
  await prisma.$disconnect();
});

it("saves how long the recording was", async () => {
  const student = await createTestUser({ role: "STUDENT" });
  userIds.push(student.id);
  const { id: sessionId } = await prisma.conversationSession.create({ data: { userId: student.id } });

  const handlers: Record<string, (data: unknown) => unknown> = {};
  const emitted: [string, { message?: string }][] = [];
  const socket = {
    data: { user: { id: student.id, role: "STUDENT" } },
    on: (event: string, fn: (data: unknown) => unknown) => { handlers[event] = fn; },
    emit: (event: string, payload: { message?: string }) => { emitted.push([event, payload]); },
  };
  initVoiceHandlers({ on: (_: string, connect: (s: unknown) => void) => connect(socket) } as never);

  // mp4 has no live captions, so no call to Deepgram
  await handlers["voice:start"]!({ sessionId, mimeType: "audio/mp4" });
  await Bun.sleep(400);
  handlers["voice:chunk"]!({ sessionId, data: Buffer.from("audio").toString("base64") });
  await Bun.sleep(1500); // listening back before Send
  await handlers["voice:end"]!({ sessionId });

  expect(emitted.filter(([event]) => event === "voice:error")).toEqual([]);
  const saved = await prisma.message.findFirstOrThrow({ where: { sessionId, role: "USER" } });
  expect(saved.audioDurationSec).toBeGreaterThanOrEqual(0.35); // timers can fire a few ms early
  expect(saved.audioDurationSec).toBeLessThan(1.5);
});
