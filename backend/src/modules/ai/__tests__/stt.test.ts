import { afterEach, describe, expect, it, mock } from "bun:test";
import * as sdk from "microsoft-cognitiveservices-speech-sdk";
import { env } from "../../../config/env.ts";

// Every GOLD/PREMIUM voice message failed on prod because browser recordings went to Azure,
// whose JavaScript SDK can only read PCM. Recordings must go to Deepgram.

const deepgram = mock(async (_audio: Buffer, _mime: string) => ({ transcript: "hello", confidence: 1, words: [] }));
mock.module("../providers/deepgram.stt.ts", () => ({ deepgramSTT: deepgram }));
const { transcribeAudio } = await import("../stt.ts");

const realKey = env.DEEPGRAM_API_KEY;
afterEach(() => {
  env.DEEPGRAM_API_KEY = realKey;
  deepgram.mockClear();
});

describe("transcribeAudio", () => {
  it.each(["audio/webm;codecs=opus", "audio/ogg", "audio/mp4"])("sends %s to Deepgram", async (mime) => {
    env.DEEPGRAM_API_KEY = "test-key";
    const audio = Buffer.from("sound");
    expect((await transcribeAudio(audio, mime)).transcript).toBe("hello");
    expect(deepgram).toHaveBeenCalledWith(audio, mime);
  });

  it("503 — says so when Deepgram is not configured", async () => {
    env.DEEPGRAM_API_KEY = undefined;
    await expect(transcribeAudio(Buffer.from("x"), "audio/webm")).rejects.toMatchObject({ statusCode: 503 });
    expect(deepgram).not.toHaveBeenCalled();
  });
});

describe("Azure SDK audio formats", () => {
  // If this fails after an SDK upgrade, compressed audio may work: recordings could get pronunciation scores.
  it("has a header for PCM (live calls) but none for WebM", () => {
    const header = (f: sdk.AudioStreamFormat) => (f as unknown as { header?: ArrayBuffer }).header;
    expect(header(sdk.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1))?.byteLength).toBe(44);
    expect(header(sdk.AudioStreamFormat.getWaveFormat(16000, 16, 1, sdk.AudioFormatTag.WEBM_OPUS))).toBeUndefined();
  });
});
