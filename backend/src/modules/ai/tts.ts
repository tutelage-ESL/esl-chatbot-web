import { env } from "../../config/env.ts";
import { htmlToPlainText } from "../../utils/aiReplyFormat.ts";
import { firstWorking, withTimeout, type Attempt } from "./fallback.ts";
import { azureTTS } from "./providers/azure.tts.ts";
import { deepgramTTS } from "./providers/deepgram.tts.ts";
import { edgeTTS } from "./providers/edge.tts.ts";
import { DEEPGRAM_VOICE, DEFAULT_TUTOR_VOICE, microsoftVoice, type TutorVoiceChoice } from "./voices.ts";

const TIMEOUT_MS = 20_000;

// Reads the tutor's reply aloud (MP3). The first provider that answers wins:
//   Production   → Azure → Deepgram → Edge, on every plan (OpenAI shut its speech models down on 2027-01-06)
//   Development  → Edge (free) → Azure → Deepgram
// Providers without a key are skipped. Edge needs no key but is unofficial, so in production it's last.
// `slow` is for beginners and for students who asked for slower speech (see speaksSlowly in voices.ts).
// Never throws: if every provider fails the buffer is empty and the learner still gets the text.
export async function generateTTS(
  text: string,
  voice: TutorVoiceChoice = DEFAULT_TUTOR_VOICE,
  slow = false,
): Promise<Buffer> {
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

  const edge = attempt("edge", () => edgeTTS(spoken, microsoftVoice(voice), slow));
  const paid: Attempt<Buffer>[] = [];
  if (env.AZURE_SPEECH_KEY) paid.push(attempt("azure", () => azureTTS(spoken, microsoftVoice(voice), slow)));
  if (env.DEEPGRAM_API_KEY) paid.push(attempt("deepgram", () => deepgramTTS(spoken, DEEPGRAM_VOICE[voice.accent][voice.gender], slow)));

  if (env.NODE_ENV === "development") {
    return (await firstWorking("TTS", [edge, ...paid])) ?? Buffer.alloc(0);
  }
  return (await firstWorking("TTS", [...paid, edge])) ?? Buffer.alloc(0);
}
