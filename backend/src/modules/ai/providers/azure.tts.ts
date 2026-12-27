import * as sdk from "microsoft-cognitiveservices-speech-sdk";
import { env } from "../../../config/env.ts";

const XML: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };

/** Azure changes the speaking pace only through SSML. */
export function toSsml(text: string, voice: string, speed: number): string {
  const safe = text.replace(/[&<>]/g, (c) => XML[c]!);
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${voice.slice(0, 5)}"><voice name="${voice}"><prosody rate="${speed}">${safe}</prosody></voice></speak>`;
}

// FREE + GOLD production TTS — Azure Neural TTS
// Voice: from voices.ts (the student's accent + gender); default en-US-JennyNeural
// Same AZURE_SPEECH_KEY as STT — no extra key or resource needed
// Free tier: 500k chars/month. Paid: $16/1M chars.
export async function azureTTS(text: string, voice = "en-US-JennyNeural", speed = 1): Promise<Buffer> {
  if (!env.AZURE_SPEECH_KEY || !env.AZURE_SPEECH_REGION) {
    throw new Error("AZURE_SPEECH_KEY or AZURE_SPEECH_REGION not configured");
  }

  const speechConfig = sdk.SpeechConfig.fromSubscription(
    env.AZURE_SPEECH_KEY,
    env.AZURE_SPEECH_REGION,
  );
  speechConfig.speechSynthesisVoiceName = voice;
  speechConfig.speechSynthesisOutputFormat =
    sdk.SpeechSynthesisOutputFormat.Audio24Khz48KBitRateMonoMp3;

  // No audio config = audio returned in result.audioData (in-memory, not played to speakers)
  const synthesizer = new sdk.SpeechSynthesizer(speechConfig);

  return new Promise((resolve, reject) => {
    const done = (result: sdk.SpeechSynthesisResult) => {
      synthesizer.close();
      if (result.reason === sdk.ResultReason.SynthesizingAudioCompleted) {
        resolve(Buffer.from(result.audioData));
      } else {
        reject(new Error(`Azure TTS failed: ${result.errorDetails ?? "Unknown error"}`));
      }
    };
    const failed = (error: string) => {
      synthesizer.close();
      reject(new Error(`Azure TTS error: ${String(error)}`));
    };
    if (speed === 1) synthesizer.speakTextAsync(text, done, failed);
    else synthesizer.speakSsmlAsync(toSsml(text, voice, speed), done, failed);
  });
}
