import { DeepgramClient } from "@deepgram/sdk";
import { env } from "../../../config/env.ts";

// Backup TTS (Deepgram Aura-2): same DEEPGRAM_API_KEY as speech-to-text, so no extra account.
// The voice comes from voices.ts (the student's accent + gender). Speed: 0.7 to 1.5.
const MAX_CHARS = 2000; // Deepgram's limit per request

export async function deepgramTTS(text: string, voice: string, speed = 1): Promise<Buffer> {
  if (!env.DEEPGRAM_API_KEY) throw new Error("DEEPGRAM_API_KEY not configured");
  const client = new DeepgramClient({ apiKey: env.DEEPGRAM_API_KEY });

  // A long reply is read in parts, split at spaces. MP3 parts can simply be joined.
  const parts = text.match(new RegExp(`.{1,${MAX_CHARS}}(?=\\s|$)`, "gs")) ?? [];
  const audio = await Promise.all(
    parts.map(async (part) => {
      const response = await client.speak.v1.audio.generate({ text: part.trim(), model: voice, encoding: "mp3", ...(speed !== 1 && { speed }) });
      return Buffer.from(await response.arrayBuffer());
    }),
  );
  return Buffer.concat(audio);
}
