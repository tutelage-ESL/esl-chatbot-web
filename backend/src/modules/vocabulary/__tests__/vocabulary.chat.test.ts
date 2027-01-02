import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { app, createTestUser, deleteTestUsers, prisma, request, type TestUser } from "../../../test/helpers.ts";
import { sendVoiceMessage } from "../../messages/voice-messages.service.ts";
import { saveLiveTurn } from "../../live/live.service.ts";
import { cleanChatWords } from "../vocabulary.service.ts";
import type { NewVocabularyWord } from "../../ai/ai.types.ts";

// Owner feedback: words from a chat only became flashcards when the chat ended, and words from
// voice messages and Voice Lab calls never did.

const g = globalThis as Record<string, unknown>;
const word = (w: string): NewVocabularyWord => ({ word: w, definition: `meaning of ${w}`, partOfSpeech: "noun", example: `A ${w}.` });
const aiFinds = (...words: string[]) => { g.__aiNewWords = words.map(word); };

let user: TestUser;
beforeAll(async () => { user = await createTestUser({ plan: "GOLD" }); });
afterEach(async () => {
  delete g.__aiNewWords;
  await prisma.vocabulary.deleteMany({ where: { userId: user.id } });
});
afterAll(() => deleteTestUsers([user.id]));

const auth = () => ({ Authorization: `Bearer ${user.token}` });
const newChat = async () =>
  (await prisma.conversationSession.create({ data: { userId: user.id, mode: "TEXT" }, select: { id: true } })).id;
const say = (chat: string) =>
  request(app).post(`/api/v1/sessions/${chat}/messages`).set(auth()).send({ content: "I like the garden" }).expect(201);
const flashcards = async (): Promise<{ id: string; word: string; source: string }[]> =>
  (await request(app).get("/api/v1/vocabulary?limit=100").set(auth()).expect(200)).body.data;

describe("words from a chat become flashcards at once", () => {
  it.each([
    ["typed message", (chat: string) => say(chat)],
    ["voice message", (chat: string) => sendVoiceMessage(user.id, chat, Buffer.from("audio"), "audio/webm", 3)],
    ["Voice Lab call", (chat: string) => saveLiveTurn(user.id, chat, "I like the garden", "Nice!")],
  ])("%s", async (_name, send) => {
    aiFinds("Garden", "breeze");
    const chat = await newChat();
    await send(chat);
    expect((await flashcards()).map((c) => [c.word, c.source]).sort()).toEqual([["breeze", "SESSION"], ["garden", "SESSION"]]);

    // The chat's summary still lists them.
    await request(app).post(`/api/v1/sessions/${chat}/end`).set(auth()).expect(200);
    const summary = await prisma.sessionEvaluation.findUniqueOrThrow({ where: { sessionId: chat } });
    expect((summary.newVocabulary as unknown as NewVocabularyWord[]).map((w) => w.word)).toEqual(["garden", "breeze"]);
  });
});

describe("a word the student deleted", () => {
  const removeAll = async () => {
    for (const c of await flashcards()) await request(app).delete(`/api/v1/vocabulary/${c.id}`).set(auth()).expect(200);
  };

  it.each([
    ["typed message", (chat: string) => say(chat)],
    ["voice message", (chat: string) => sendVoiceMessage(user.id, chat, Buffer.from("audio"), "audio/webm", 3)],
    ["Voice Lab call", (chat: string) => saveLiveTurn(user.id, chat, "I like the garden", "Nice!")],
  ])("doesn't come back in the same chat: %s", async (_name, send) => {
    const chat = await newChat();
    aiFinds("garden");
    await send(chat);
    await removeAll();

    aiFinds("Garden", "breeze");
    await send(chat);
    expect((await flashcards()).map((c) => c.word)).toEqual(["breeze"]);
  });

  it("can be picked again in another chat", async () => {
    aiFinds("garden");
    await say(await newChat());
    await removeAll();
    await say(await newChat());
    expect((await flashcards()).map((c) => c.word)).toEqual(["garden"]);
  });
});

describe("cleanChatWords", () => {
  it("drops repeats and anything that isn't an English word with a definition", () => {
    const raw = [word("Take off"), word("take off "), word("باخ"), { word: "sky" }, { word: 7, definition: "x" }, null, word("sky")];
    expect(cleanChatWords(raw as NewVocabularyWord[]).map((w) => w.word)).toEqual(["take off", "sky"]);
  });
});
