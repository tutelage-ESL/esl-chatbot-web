import { logger } from "../../config/logger.ts";
import { Sentry } from "../../config/sentry.ts";

/** One way to get a result, e.g. "azure" for speech. */
export interface Attempt<T> {
  provider: string;
  run: () => Promise<T>;
}

/**
 * Tries each provider in order and returns the first answer, or null when all of them failed.
 * Every failure is logged with its real reason, so an outage stays visible even though the
 * learner doesn't notice it. Search the server logs for the label, e.g. "[TTS]".
 */
export async function firstWorking<T>(label: string, attempts: Attempt<T>[]): Promise<T | null> {
  for (const [i, { provider, run }] of attempts.entries()) {
    try {
      return await run();
    } catch (err) {
      const next = attempts[i + 1]?.provider ?? "none";
      logger.warn(`[${label}] ${provider} failed, next: ${next}. Reason: ${err instanceof Error ? err.message : String(err)}`);
      Sentry.withScope((scope) => {
        scope.setLevel(next === "none" ? "error" : "warning");
        scope.setTag("ai.provider", provider);
        scope.setTag("ai.fallback", next);
        Sentry.captureException(err);
      });
    }
  }
  return null;
}

/** Rejects when `work` takes too long, so a hanging provider can't hold up the next one. */
export async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer after ${ms / 1000}s`)), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
