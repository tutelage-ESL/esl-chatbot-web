import { afterAll, beforeEach, expect, it, spyOn } from "bun:test";
import { createTestUser, deleteTestUsers, prisma } from "../../test/helpers.ts";
import { fib } from "../../config/fib.ts";
import { fibCheckouts, initiateFibSubscription } from "../../modules/subscriptions/subscriptions.service.ts";
import { runFibReconcileJob } from "../fib-reconcile.job.ts";

// The job may only skip a run when no payment can be waiting: a skipped payment is lost money.

const HOUR = 60 * 60 * 1000;
const nextHour = Math.ceil(Date.now() / HOUR) * HOUR;
const onTheHour = new Date(nextHour);
const quarterPast = new Date(nextHour + 15 * 60 * 1000);

const ids: string[] = [];
const asked: string[] = [];
const get = spyOn(fib!, "getSubscription").mockImplementation((async (id: string) => {
  asked.push(id);
  return { status: "DRAFT" };
}) as never);
const create = spyOn(fib!, "createSubscription").mockImplementation((async () => ({
  subscriptionId: crypto.randomUUID(), validUntil: new Date(nextHour + 36 * HOUR).toISOString(), qrCode: "qr", readableCode: "code", appLink: "link",
})) as never);

beforeEach(() => { asked.length = 0; });
afterAll(async () => {
  get.mockRestore();
  create.mockRestore();
  await deleteTestUsers(ids);
});

it("checks a new payment every 15 minutes, and otherwise only once an hour", async () => {
  const user = await createTestUser({ status: "ACTIVE" });
  ids.push(user.id);
  fibCheckouts.lastAt = 0;
  const { fibSubscriptionId } = await initiateFibSubscription(user.id, { plan: "GOLD", intervalMonths: 1 });

  await runFibReconcileJob(quarterPast);
  expect(asked).toContain(fibSubscriptionId);

  asked.length = 0;
  fibCheckouts.lastAt = quarterPast.getTime() - 3 * HOUR;
  await runFibReconcileJob(quarterPast);
  expect(asked).toEqual([]);
  await runFibReconcileJob(onTheHour);
  expect(asked).toContain(fibSubscriptionId);
});
