import type { Plan } from "@prisma/client";
import { env } from "../../config/env.ts";
import { htmlToPlainText } from "../../utils/aiReplyFormat.ts";
import { firstWorking, withTimeout, type Attempt } from "./fallback.ts";
import { azureTTS } from "./providers/azure.tts.ts";
import { deepgramTTS } from "./providers/deepgram.tts.ts";
import { edgeTTS } from "./providers/edge.tts.ts";
import { openaiTTS } from "./providers/openai.tts.ts";
import { DEEPGRAM_VOICE, DEFAULT_TUTOR_VOICE, microsoftVoice, OPENAI_VOICE, type TutorVoiceChoice } from "./voices.ts";

const TIMEOUT_MS = 20_000;
// 1 = the voice's normal pace. Every provider takes a multiplier; Deepgram's lowest is 0.7.
const SLOW_SPEED = 0.8;

// Reads the tutor's reply aloud (MP3). The first provider that answers wins:
//   Production   → OpenAI (PREMIUM, American only: it has no British voices) → Azure → Deepgram → Edge
//   Development  → Edge (free) → Azure → Deepgram
// Providers without a key are skipped. Edge needs no key but is unofficial, so in production it's last.
// `slow` is for beginners and for students who asked for slower speech.
// Never throws: if every provider fails the buffer is empty and the learner still gets the text.
export async function generateTTS(
  text: string,
  plan: Plan,
  voice: TutorVoiceChoice = DEFAULT_TUTOR_VOICE,
  { slow = false }: { slow?: boolean } = {},
): Promise<Buffer> {
  const speed = slow ? SLOW_SPEED : 1;
  // Replies are stored as HTML. Always strip here, so no caller can make the tutor read tags aloud.
  const spoken = htmlToPlainText(text);
  if (!spoken.trim()) return Buffer.alloc(0);

  const attempt = (provider: string, speak: () => Promise<Buffer>): Attempt<Buffer> => ({
    provider,
    run: async () => {
      const audio = await withTimeout(speak(), TIMEOUT_MS);
      if (audio.length === 0) throw new Error("Returned no audio");
      return audio;
    },
  });

  const edge = attempt("edge", () => edgeTTS(spoken, microsoftVoice(voice), speed));
  const paid: Attempt<Buffer>[] = [];
  if (env.AZURE_SPEECH_KEY) paid.push(attempt("azure", () => azureTTS(spoken, microsoftVoice(voice), speed)));
  if (env.DEEPGRAM_API_KEY) paid.push(attempt("deepgram", () => deepgramTTS(spoken, DEEPGRAM_VOICE[voice.accent][voice.gender], speed)));

  if (env.NODE_ENV === "development") {
    return (await firstWorking("TTS", [edge, ...paid])) ?? Buffer.alloc(0);
  }
  if (plan === "PREMIUM" && voice.accent === "US" && env.OPENAI_API_KEY) {
    paid.unshift(attempt("openai", () => openaiTTS(spoken, OPENAI_VOICE[voice.gender], speed)));
  }
  return (await firstWorking("TTS", [...paid, edge])) ?? Buffer.alloc(0);
}
