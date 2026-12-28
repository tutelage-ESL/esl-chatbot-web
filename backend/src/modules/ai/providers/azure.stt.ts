import * as sdk from "microsoft-cognitiveservices-speech-sdk";
import { env } from "../../../config/env.ts";
import type { STTResult, PronunciationIssue } from "../ai.types.ts";

// Speech-to-text + pronunciation scores for GOLD/PREMIUM live calls.
// GOLD: basic assessment (accuracy + fluency + completeness)
// PREMIUM: full assessment (+ prosody score)
// ⚠️ Raw 16 kHz 16-bit mono PCM only. The JavaScript SDK builds no header for WebM, OGG or MP3
// and crashes with "this.binaryBody.byteLength", so decode anything else to PCM first.

export async function azureSTT(
  pcm: Buffer,
  plan: "GOLD" | "PREMIUM",
  // en-GB for a student learning British English, so their pronunciation is scored against it.
  language: "en-US" | "en-GB" = "en-US",
): Promise<STTResult> {
  if (!env.AZURE_SPEECH_KEY || !env.AZURE_SPEECH_REGION) {
    throw new Error("AZURE_SPEECH_KEY or AZURE_SPEECH_REGION not configured");
  }

  const speechConfig = sdk.SpeechConfig.fromSubscription(
    env.AZURE_SPEECH_KEY,
    env.AZURE_SPEECH_REGION,
  );
  speechConfig.speechRecognitionLanguage = language;

  const pushStream = sdk.AudioInputStream.createPushStream(sdk.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1));
  // Copy Buffer into a clean ArrayBuffer (Azure SDK write() requires ArrayBuffer, not Buffer)
  const arrayBuffer = new ArrayBuffer(pcm.length);
  new Uint8Array(arrayBuffer).set(pcm);
  pushStream.write(arrayBuffer);
  pushStream.close();

  const audioConfig = sdk.AudioConfig.fromStreamInput(pushStream);
  const recognizer = new sdk.SpeechRecognizer(speechConfig, audioConfig);

  // Pronunciation assessment config
  // Empty reference text = freestyle (assesses whatever was said, no word-for-word comparison)
  const pronConfig = new sdk.PronunciationAssessmentConfig(
    "",
    sdk.PronunciationAssessmentGradingSystem.HundredMark,
    sdk.PronunciationAssessmentGranularity.Phoneme,
    true, // enableMiscue: detect insertions and omissions
  );
  if (plan === "PREMIUM") {
    pronConfig.enableProsodyAssessment = true;
  }
  pronConfig.applyTo(recognizer);

  return new Promise((resolve, reject) => {
    recognizer.recognizeOnceAsync(
      (result) => {
        recognizer.close();

        if (result.reason === sdk.ResultReason.RecognizedSpeech) {
          const pron = sdk.PronunciationAssessmentResult.fromResult(result);

          // Extract words with low accuracy as pronunciation issues
          type WordResult = { Word?: string; PronunciationAssessment?: { AccuracyScore?: number; ErrorType?: string } };
          const wordResults: WordResult[] =
            ((pron.detailResult as { Words?: unknown[] })?.Words ?? []) as WordResult[];

          const issues: PronunciationIssue[] = wordResults
            .filter((w) => (w.PronunciationAssessment?.AccuracyScore ?? 100) < 60)
            .map((w) => ({
              word: w.Word ?? "",
              issue: `${w.PronunciationAssessment?.ErrorType ?? "Low accuracy"}: ${(w.PronunciationAssessment?.AccuracyScore ?? 0).toFixed(0)}%`,
              suggestion: w.Word ?? "",
            }));

          resolve({
            transcript: result.text,
            confidence: 1,
            words: [],
            pronunciation: {
              accuracyScore: Math.round(pron.accuracyScore ?? 0),
              fluencyScore: Math.round(pron.fluencyScore ?? 0),
              completenessScore: Math.round(pron.completenessScore ?? 0),
              prosodyScore: plan === "PREMIUM" ? Math.round(pron.prosodyScore ?? 0) : null,
              overallScore: Math.round(pron.pronunciationScore ?? 0),
              issues,
            },
          });
        } else if (result.reason === sdk.ResultReason.NoMatch) {
          reject(new Error("Azure STT: No speech detected in audio"));
        } else {
          const cancellation = sdk.CancellationDetails.fromResult(result);
          reject(new Error(`Azure STT canceled: ${cancellation.errorDetails ?? "Unknown error"}`));
        }
      },
      (error) => {
        recognizer.close();
        reject(new Error(`Azure STT error: ${String(error)}`));
      },
    );
  });
}
