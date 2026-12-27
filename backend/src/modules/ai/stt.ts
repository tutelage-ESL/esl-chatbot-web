import { env } from "../../config/env.ts";
import { AppError } from "../../utils/AppError.ts";
import { deepgramSTT } from "./providers/deepgram.stt.ts";
import type { STTResult } from "./ai.types.ts";

/**
 * Recorded voice messages → text. Deepgram on every plan.
 *
 * Azure (pronunciation scores) is deliberately not used here: its JavaScript SDK only reads
 * raw PCM, and browsers record WebM, OGG or MP4. Sending those crashed every GOLD/PREMIUM
 * voice message ("this.binaryBody.byteLength"). Live calls do send PCM, so they call
 * azureSTT directly and keep their pronunciation scores.
 */
export async function transcribeAudio(audioBuffer: Buffer, mimeType: string): Promise<STTResult> {
  if (!env.DEEPGRAM_API_KEY) {
    throw new AppError("Speech-to-text service not configured. Add DEEPGRAM_API_KEY to Infisical.", 503);
  }
  return deepgramSTT(audioBuffer, mimeType);
}
