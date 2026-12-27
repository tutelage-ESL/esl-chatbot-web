import { afterAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { env } from "../../../config/env.ts";

// A Gold learner's chat reply was silent on prod: Azure failed and nothing took over.

const { toSsml } = await import("../providers/azure.tts.ts"); // the real one, before it is mocked
const ok = (name: string) => async (_text: string, _voice?: string, _speed?: number) => Buffer.from(name);
const azure = mock(ok("azure"));
const openai = mock(ok("openai"));
const edge = mock(ok("edge"));
mock.module("../providers/azure.tts.ts", () => ({ azureTTS: azure, toSsml }));
mock.module("../providers/openai.tts.ts", () => ({ openaiTTS: openai }));
mock.module("../providers/edge.tts.ts", () => ({ edgeTTS: edge }));
const { generateTTS } = await import("../tts.ts");

// Deepgram runs for real, only its HTTP call is faked.
const requests: { url: string; text: string }[] = [];
let deepgramStatus = 200;
const http = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
  const req = new Request(input as string, init);
  requests.push({ url: req.url, text: ((await req.json()) as { text: string }).text });
  return deepgramStatus === 200 ? new Response("deepgram") : Response.json({ err_msg: "no credit" }, { status: deepgramStatus });
}) as unknown as typeof fetch);

const keys = { AZURE_SPEECH_KEY: env.AZURE_SPEECH_KEY, OPENAI_API_KEY: env.OPENAI_API_KEY, DEEPGRAM_API_KEY: env.DEEPGRAM_API_KEY };
beforeEach(() => {
  Object.assign(env, { AZURE_SPEECH_KEY: "k", OPENAI_API_KEY: "k", DEEPGRAM_API_KEY: "k" });
  for (const [fn, name] of [[azure, "azure"], [openai, "openai"], [edge, "edge"]] as const) fn.mockReset().mockImplementation(ok(name));
  requests.length = 0;
  deepgramStatus = 200;
});
afterAll(() => {
  Object.assign(env, keys);
  http.mockRestore();
});

const US = { accent: "US", gender: "FEMALE" } as const;
const GB = { accent: "GB", gender: "MALE" } as const;
const down = async () => { throw new Error("Unable to contact server"); };
const speak = async (...args: Parameters<typeof generateTTS>) => (await generateTTS(...args)).toString();

describe("generateTTS", () => {
  it("uses each plan's own voice first, without its HTML tags", async () => {
    expect(await speak("<p>Hi <strong>there</strong></p>", "GOLD", US)).toBe("azure");
    expect(azure.mock.calls[0]).toEqual(["Hi there", "en-US-JennyNeural", 1]);
    expect(await speak("Hi", "PREMIUM", US)).toBe("openai");
    expect(await speak("Hi", "PREMIUM", GB)).toBe("azure"); // OpenAI has no British voices
  });

  it.each([[US, "aura-2-thalia-en"], [GB, "aura-2-draco-en"]] as const)("Azure down: Deepgram answers in the same accent (%p)", async (voice, model) => {
    azure.mockImplementation(down);
    expect(await speak("Hello", "GOLD", voice)).toBe("deepgram");
    expect(requests[0]?.url).toContain(`model=${model}`);
    expect(requests[0]?.url).toContain("encoding=mp3");
  });

  it("treats an empty answer as a failure", async () => {
    azure.mockImplementation(async () => Buffer.alloc(0));
    expect(await speak("Hello", "FREE", US)).toBe("deepgram");
  });

  it("sends Deepgram a long reply in parts of at most 2000 characters, losing no words", async () => {
    azure.mockImplementation(down);
    const long = Array.from({ length: 900 }, (_, i) => `word${i}`).join(" ");
    expect(await speak(long, "GOLD", US)).toMatch(/^(deepgram)+$/);
    expect(requests.length).toBeGreaterThan(1);
    expect(requests.every((r) => r.text.length <= 2000)).toBe(true);
    expect(requests.map((r) => r.text).join(" ")).toBe(long);
  });

  it("goes down the whole list, and stays silent instead of failing when nothing works", async () => {
    openai.mockImplementation(down);
    azure.mockImplementation(down);
    deepgramStatus = 402;
    expect(await speak("Hello", "PREMIUM", US)).toBe("edge");
    edge.mockImplementation(down);
    expect((await generateTTS("Hello", "PREMIUM", US)).length).toBe(0);
  });

  it("speaks slower through every provider for a beginner or on request", async () => {
    await generateTTS("Hello", "PREMIUM", US, { slow: true });
    await generateTTS("Hello", "GOLD", US, { slow: true });
    expect(openai.mock.lastCall?.[2]).toBe(0.8);
    expect(azure.mock.lastCall?.[2]).toBe(0.8);
    azure.mockImplementation(down);
    await generateTTS("Hello", "GOLD", US, { slow: true });
    expect(requests.at(-1)?.url).toContain("speed=0.8");
    await generateTTS("Hello", "GOLD", US);
    expect(requests.at(-1)?.url).not.toContain("speed");
    deepgramStatus = 402;
    await generateTTS("Hello", "GOLD", US, { slow: true });
    expect(edge.mock.lastCall?.[2]).toBe(0.8);
  });

  it("asks Azure for a slower voice without breaking on symbols", () => {
    const ssml = toSsml("Fish & chips < 5", "en-GB-RyanNeural", 0.8);
    expect(ssml).toContain('xml:lang="en-GB"><voice name="en-GB-RyanNeural"><prosody rate="0.8">Fish &amp; chips &lt; 5</prosody>');
  });
});
