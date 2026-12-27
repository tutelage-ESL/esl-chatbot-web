import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";
import type { Plan } from "@prisma/client";
import { env } from "../../../config/env.ts";
import type { AIResponse } from "../ai.types.ts";

const tried: string[] = [];
let broken: string[] = [];
const answer = async (name: string) => {
  tried.push(name);
  if (broken.includes(name)) throw new Error("429 You exceeded your current quota, please check your plan and billing details.");
  return { reply: name } as AIResponse;
};
mock.module("../providers/gemini.llm.ts", () => ({
  DEV_FALLBACK_MODEL: "lite",
  callGeminiLLM: (...args: unknown[]) => answer(args[5] === "lite" ? "lite" : "flash"),
}));
mock.module("../providers/openai.llm.ts", () => ({ callOpenAILLM: () => answer("openai") }));
const { generateReply } = await import("../llm.ts");

const keys = { GEMINI_API_KEY: env.GEMINI_API_KEY, OPENAI_API_KEY: env.OPENAI_API_KEY };
beforeEach(() => {
  Object.assign(env, { GEMINI_API_KEY: "k", OPENAI_API_KEY: "k" });
  tried.length = 0;
  broken = [];
});
afterAll(() => void Object.assign(env, keys));

const ask = (plan: Plan) => generateReply("Hi", [], null, plan, {});

describe("generateReply", () => {
  it.each([
    ["FREE", ["lite", "openai"]],
    ["GOLD", ["flash", "lite", "openai"]],
    ["PREMIUM", ["openai", "flash", "lite"]],
  ] as const)("%s tries %p in that order", async (plan, order) => {
    expect((await ask(plan)).reply).toBe(order[0]);
    tried.length = 0;
    broken = order.slice(0, -1);
    expect((await ask(plan)).reply).toBe(order.at(-1)!);
    expect(tried).toEqual([...order]);
  });

  it("503 — a plain sentence when everything fails, never the provider's own error", async () => {
    broken = ["flash", "lite", "openai"];
    await expect(ask("GOLD")).rejects.toMatchObject({
      statusCode: 503,
      message: "The AI tutor is busy right now. Please try again in a moment.",
    });
  });

  it("skips providers without a key", async () => {
    env.OPENAI_API_KEY = undefined;
    broken = ["lite"];
    await expect(ask("FREE")).rejects.toMatchObject({ statusCode: 503 });
    expect(tried).toEqual(["lite"]);
  });
});
