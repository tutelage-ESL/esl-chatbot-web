import { afterAll, expect, it, spyOn } from "bun:test";
import { EventEmitter } from "events";
import type { Namespace } from "socket.io";
import { prisma } from "../../config/database.ts";
import { createTestUser } from "../../test/helpers.ts";
import { initVoiceHandlers } from "../voice.socket.ts";

const ids: string[] = [];
afterAll(async () => void (await prisma.user.deleteMany({ where: { id: { in: ids } } })));

it("voice:error never shows the learner an internal error", async () => {
  const user = await createTestUser({ plan: "GOLD", status: "ACTIVE" });
  ids.push(user.id);
  const session = await prisma.conversationSession.create({ data: { userId: user.id, mode: "VOICE" } });

  const namespace = new EventEmitter();
  initVoiceHandlers(namespace as unknown as Namespace);
  const socket = Object.assign(new EventEmitter(), { data: { user: { id: user.id, role: "STUDENT" } } });
  namespace.emit("connection", socket);

  const started = new Promise((resolve) => socket.once("voice:started", resolve));
  socket.emit("voice:start", { sessionId: session.id, mimeType: "audio/mp4" });
  await started;
  socket.emit("voice:chunk", { sessionId: session.id, data: "AAAA" });

  const secret = "429 You exceeded your current quota, please check your plan and billing details.";
  // Any step inside the voice pipeline will do; Prisma's client can't be spied on.
  const failure = spyOn(crypto, "randomUUID").mockImplementation(() => { throw new Error(secret); });
  try {
    const error = new Promise((resolve) => socket.once("voice:error", resolve));
    socket.emit("voice:end", { sessionId: session.id });
    expect(await error).toMatchObject({ code: "INTERNAL_ERROR", message: "Failed to process voice message" });
  } finally {
    failure.mockRestore();
  }
});
