/**
 * Rate limits as they run in production on Render. They are switched off outside production,
 * so this file turns production on for its own tests. Counters live as long as the process:
 * every test uses its own addresses.
 */
import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { app, request, prisma, SEED, createTestUser, expiredToken, login, signAccess, uniqueId, wrongSecretToken } from "../../test/helpers.ts";
import { env } from "../../config/env.ts";

const before = { NODE_ENV: env.NODE_ENV, RENDER: env.RENDER };
beforeAll(() => { Object.assign(env, { NODE_ENV: "production", RENDER: "true" }); });
afterAll(() => { Object.assign(env, before); });

let lastAddress = 0;
/** A fresh visitor address (198.18.0.0/15 is reserved for testing). */
const newAddress = () => `198.18.${Math.floor(++lastAddress / 250)}.${(lastAddress % 250) + 1}`;
let proxy = 0;
/** What Render sends: the visitor in CF-Connecting-IP, and a proxy that keeps changing. */
const via = (address: string) => ({ "CF-Connecting-IP": address, "X-Forwarded-For": `${address}, 172.70.1.${(proxy++ % 250) + 1}` });

const remaining = (res: { headers: Record<string, string> }) => Number(/remaining=(\d+)/.exec(res.headers.ratelimit ?? "")?.[1]);
const post = (path: string, address: string, body: object) => request(app).post(`/api/v1/auth${path}`).set(via(address)).send(body);
const health = (headers: Record<string, string>) => request(app).get("/health").set(headers);

/** Sends `count` requests a few at a time and returns their status codes. */
async function many(count: number, send: (i: number) => PromiseLike<{ status: number }>): Promise<number[]> {
  const statuses: number[] = [];
  for (let i = 0; i < count; i += 20) {
    const batch = Array.from({ length: Math.min(20, count - i) }, (_, j) => send(i + j));
    statuses.push(...(await Promise.all(batch)).map((r) => r.status));
  }
  return statuses;
}

describe("Whose address is counted", () => {
  it("counts one visitor as one, whichever proxy the request came through", async () => {
    const visitor = newAddress();
    const left = [];
    for (let i = 0; i < 4; i++) left.push(remaining(await health(via(visitor))));
    expect(left).toEqual([1999, 1998, 1997, 1996]);
  });

  it("keeps two visitors behind the same proxy apart", async () => {
    const sameProxy = "172.70.9.9";
    const visit = (ip: string) => health({ "CF-Connecting-IP": ip, "X-Forwarded-For": `${ip}, ${sameProxy}` });
    await visit(newAddress());
    expect(remaining(await visit(newAddress()))).toBe(1999);
  });

  it("ignores the header outside Render, where a visitor could send it", async () => {
    env.RENDER = undefined;
    try {
      const real = newAddress();
      await health({ "CF-Connecting-IP": newAddress(), "X-Forwarded-For": real });
      expect(remaining(await health({ "CF-Connecting-IP": newAddress(), "X-Forwarded-For": real }))).toBe(1998);
    } finally {
      env.RENDER = "true";
    }
  });

  it("ignores a header that isn't an address", async () => {
    const real = newAddress();
    await health({ "CF-Connecting-IP": "one", "X-Forwarded-For": real });
    expect(remaining(await health({ "CF-Connecting-IP": "two", "X-Forwarded-For": real }))).toBe(1998);
  });

  it("saves the visitor's address with the accepted terms", async () => {
    const visitor = newAddress();
    const name = `ip_${uniqueId()}`.slice(0, 30);
    const res = await post("/register", visitor, {
      username: name, email: `${name}@tutelage.test`, password: "password123", displayName: "Ip Test", acceptAgreement: true,
    });
    expect(res.status).toBe(201);
    const user = await prisma.user.findUniqueOrThrow({ where: { username: name }, include: { agreements: true } });
    await prisma.user.delete({ where: { id: user.id } });
    expect(user.agreements[0]?.ipAddress).toBe(visitor);
  });
});

describe("Signing in", () => {
  it("stops the 11th wrong password for one account, and says how long to wait", async () => {
    const attacker = newAddress();
    const guess = () => post("/login", attacker, { username: "victim_one", password: "wrong" });
    expect(await many(10, guess)).toEqual(Array(10).fill(400));
    const blocked = await guess();
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    // Capital letters are not a new account.
    expect((await post("/login", attacker, { username: "Victim_One", password: "wrong" })).status).toBe(429);
  });

  it("does not block the class, or the owner elsewhere, because of one student", async () => {
    const school = newAddress();
    await many(11, () => post("/login", school, { username: SEED.yuki.username, password: "wrong" }));
    expect((await post("/login", school, SEED.yuki)).status).toBe(429);
    expect((await post("/login", school, SEED.ali)).status).toBe(200);
    expect((await post("/login", newAddress(), SEED.yuki)).status).toBe(200);
  });

  it("lets a class of 30 sign in from one Wi-Fi, each with one mistake", async () => {
    const school = newAddress();
    expect(await many(30, (i) => post("/login", school, { username: `class_${i}`, password: "typo" }))).not.toContain(429);
    // Right passwords never use up the limit.
    for (let i = 0; i < 3; i++) expect(await many(4, () => post("/login", school, SEED.ali))).toEqual([200, 200, 200, 200]);
  });

  it("stops one address going through many accounts", async () => {
    const attacker = newAddress();
    expect(await many(100, (i) => post("/login", attacker, { username: `list_${i}`, password: "password123" }))).not.toContain(429);
    expect((await post("/login", attacker, { username: "list_100", password: "password123" })).status).toBe(429);
  });

  it("counts wrong current passwords per person, not per address", async () => {
    const school = newAddress();
    const [one, two] = await Promise.all([createTestUser(), createTestUser()]);
    const change = (id: string) =>
      request(app).post("/api/v1/auth/change-password").set(via(school)).set("Authorization", `Bearer ${signAccess({ sub: id })}`)
        .send({ currentPassword: "not-it-1", newPassword: "password456" });
    await many(10, () => change(one.id));
    const statuses = [(await change(one.id)).status, (await change(two.id)).status];
    await prisma.user.deleteMany({ where: { id: { in: [one.id, two.id] } } });
    expect(statuses[0]).toBe(429);
    expect(statuses[1]).not.toBe(429);
  });
});

describe("Codes by email", () => {
  for (const [path, extra] of [["/reset-password", { newPassword: "password456" }], ["/verify-email", {}]] as const) {
    it(`${path}: 10 guesses per email, even from different addresses`, async () => {
      const email = `codes_${uniqueId()}@tutelage.test`;
      const guess = (to: string) => post(path, newAddress(), { email: to, otp: "000000", ...extra });
      expect(await many(10, () => guess(email))).not.toContain(429);
      expect((await guess(email)).status).toBe(429);
      expect((await guess(`other_${email}`)).status).not.toBe(429);
    });
  }

  it("sends at most 5 reset emails an hour to one email", async () => {
    const email = `mail_${uniqueId()}@tutelage.test`;
    const ask = () => post("/forgot-password", newAddress(), { email });
    expect(await many(5, ask)).not.toContain(429);
    expect((await ask()).status).toBe(429);
  });
});

describe("Signed-in people behind one address (the website's server, a class)", () => {
  const me = (address: string, token: string) => request(app).get("/api/v1/auth/me").set(via(address)).set("Authorization", `Bearer ${token}`);

  it("counts each person on their own, also with a token that just expired", async () => {
    const server = newAddress();
    const [one, two] = [`one_${uniqueId()}`, `two_${uniqueId()}`];
    expect(remaining(await me(server, signAccess({ sub: one })))).toBe(999);
    expect(remaining(await me(server, signAccess({ sub: two })))).toBe(999);
    expect(remaining(await me(newAddress(), signAccess({ sub: one })))).toBe(998);

    const old = expiredToken();
    const first = await me(server, old);
    expect(first.status).toBe(401);
    expect(remaining(await me(newAddress(), old))).toBe(remaining(first) - 1);
  });

  it("counts a forged token by address, so inventing users gains nothing", async () => {
    const attacker = newAddress();
    expect(remaining(await me(attacker, wrongSecretToken()))).toBe(1999);
    expect(remaining(await me(attacker, "not.a.token"))).toBe(1998);
  });

  it("limits session refreshes per person", async () => {
    const server = newAddress();
    const [ali, yuki] = [await login(SEED.ali), await login(SEED.yuki)];
    const refresh = (refreshToken: string) => post("/refresh", server, { refreshToken });
    expect(await many(30, () => refresh(ali.refreshToken))).toEqual(Array(30).fill(200));
    expect((await refresh(ali.refreshToken)).status).toBe(429);
    expect((await refresh(yuki.refreshToken)).status).toBe(200);
    // Refreshes leave the shared limit of the address alone.
    expect(remaining(await health(via(server)))).toBe(1999);
  });
});
