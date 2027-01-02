import { afterAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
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
const { generateReply } = await import("../llm.ts");

// OpenAI runs for real, only its HTTP call is faked.
let sent: Record<string, unknown> = {};
const http = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request, init?: RequestInit) => {
  sent = (await new Request(input as string, init).json()) as Record<string, unknown>;
  tried.push("openai");
  if (broken.includes("openai")) return Response.json({ error: { message: "The model has been shut down", code: "model_not_found" } }, { status: 404 });
  return Response.json({ choices: [{ message: { role: "assistant", content: JSON.stringify({ reply: "openai", evaluation: {} }) } }] });
}) as unknown as typeof fetch);

const keys = { GEMINI_API_KEY: env.GEMINI_API_KEY, OPENAI_API_KEY: env.OPENAI_API_KEY };
beforeEach(() => {
  Object.assign(env, { GEMINI_API_KEY: "k", OPENAI_API_KEY: "k" });
  tried.length = 0;
  broken = [];
});
afterAll(() => {
  Object.assign(env, keys);
  http.mockRestore();
});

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

  // gpt-5-mini was shut down on 2026-12-11. Its successor refuses "minimal", so the two change together.
  it("asks OpenAI for a model that still exists, with settings it accepts", async () => {
    await ask("PREMIUM");
    expect(sent).toMatchObject({ model: "gpt-6.1-terra", reasoning_effort: "none", response_format: { type: "json_object" } });
  });

  it.each([
    ["FREE", ["lite", "openai"]],
    ["GOLD", ["lite", "flash", "openai"]],
    ["PREMIUM", ["lite", "flash", "openai"]],
  ] as const)("a call turn only needs scores, so %s starts with the cheapest model", async (plan, order) => {
    broken = order.slice(0, -1);
    await generateReply("Hi", [], null, plan, { spoken: true, tutorReply: "" });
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
