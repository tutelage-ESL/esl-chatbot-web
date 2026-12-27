import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { app, createTestUser, deleteTestUsers, prisma, request, type TestUser } from "../../../test/helpers.ts";
import { sendVoiceMessage } from "../../messages/voice-messages.service.ts";
import { saveLiveTurn } from "../../live/live.service.ts";
import { chatWords } from "../vocabulary.chat.ts";
import type { NewVocabularyWord } from "../../ai/ai.types.ts";

// Owner feedback: words from a chat only became flashcards when the chat ended, and words from
// voice messages and Voice Lab calls never did.

const g = globalThis as Record<string, unknown>;
const word = (w: string): NewVocabularyWord => ({ word: w, definition: `meaning of ${w}`, partOfSpeech: "noun", example: `A ${w}.` });
const aiFinds = (...words: string[]) => { g.__aiOverride = { evaluation: { newWords: words.map(word) } }; };
const letters = (i: number) => `word${String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26))}`;

let user: TestUser;
beforeAll(async () => { user = await createTestUser({ plan: "GOLD" }); });
afterEach(async () => {
  delete g.__aiOverride;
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
const names = async () => (await flashcards()).map((c) => c.word).sort();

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

  it("a word the learner deleted doesn't come back later in the chat or when it ends", async () => {
    aiFinds("garden");
    const chat = await newChat();
    await say(chat);
    const [card] = await flashcards();
    await request(app).delete(`/api/v1/vocabulary/${card!.id}`).set(auth()).expect(200);

    aiFinds("garden", "breeze");
    await say(chat);
    expect(await names()).toEqual(["breeze"]);
    await request(app).post(`/api/v1/sessions/${chat}/end`).set(auth()).expect(200);
    expect(await names()).toEqual(["breeze"]);
  });

  it("keeps the review progress of a word they already have", async () => {
    await prisma.vocabulary.create({ data: { userId: user.id, word: "garden", definition: "mine", reviewCount: 4, srsInterval: 9 } });
    aiFinds("garden");
    await say(await newChat());
    expect(await prisma.vocabulary.findMany({ where: { userId: user.id }, select: { definition: true, reviewCount: true, srsInterval: true } }))
      .toEqual([{ definition: "mine", reviewCount: 4, srsInterval: 9 }]);
  });

  it("adds at most 20 words from one chat", async () => {
    const chat = await newChat();
    for (let i = 0; i < 24; i += 3) {
      aiFinds(letters(i), letters(i + 1), letters(i + 2));
      await say(chat);
    }
    expect(await names()).toEqual(Array.from({ length: 20 }, (_, i) => letters(i)));
  });
});

describe("chatWords", () => {
  it("drops repeats and anything that isn't an English word with a definition", () => {
    const raw = [word("Take off"), word("take off "), word("باخ"), { word: "sky" }, { word: 7, definition: "x" }, null, word("sky")];
    expect(chatWords(raw as NewVocabularyWord[]).map((w) => w.word)).toEqual(["take off", "sky"]);
  });
});
