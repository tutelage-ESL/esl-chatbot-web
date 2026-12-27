import { describe, it, expect, beforeAll, afterAll, spyOn } from "bun:test";
import bcryptjs from "bcryptjs";
import jwt from "jsonwebtoken";
import { createHash } from "crypto";
import {
  app,
  request,
  SEED,
  login,
  signAccess,
  signRefresh,
  expiredToken,
  wrongSecretToken,
  uniqueId,
  createTestUser,
  type TestUser,
} from "../../../test/helpers.ts";
import { prisma } from "../../../config/database.ts";
import { env } from "../../../config/env.ts";
import { CURRENT_AGREEMENT } from "../agreement.content.ts";

/** Mirrors auth.service.ts hashToken — SHA-256 hex of the plaintext OTP. */
const hashOtp = (otp: string) => createHash("sha256").update(otp).digest("hex");

// ─── Fixtures created directly in the DB for states unreachable via the API ───
// (a Google-only account has no password; a deactivated account can't be made
// through register). All tracked and deleted in afterAll — cascade removes
// owned rows (profile/subscription/metrics/refresh tokens).

const createdUserIds: string[] = [];

let googleOnlyUserId: string;
let inactiveUserId: string;
const NONEXISTENT_USER_ID = "00000000-0000-0000-0000-000000000abc";

beforeAll(async () => {
  const uid = uniqueId();
  const pw = await bcryptjs.hash("password123", 10);

  const googleUser = await prisma.user.create({
    data: {
      username: `gonly_${uid}`,
      email: `gonly_${uid}@tutelage.test`,
      displayName: "Google Only",
      authProvider: "GOOGLE",
      googleId: `gid_${uid}`,
      // password intentionally omitted → null
    },
  });
  googleOnlyUserId = googleUser.id;
  createdUserIds.push(googleUser.id);

  const inactiveUser = await prisma.user.create({
    data: {
      username: `inact_${uid}`,
      email: `inact_${uid}@tutelage.test`,
      displayName: "Inactive User",
      authProvider: "LOCAL",
      password: pw,
      isActive: false,
    },
  });
  inactiveUserId = inactiveUser.id;
  createdUserIds.push(inactiveUser.id);
});

afterAll(async () => {
  if (createdUserIds.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  }
  await prisma.$disconnect();
});

// ─── Verified but INACTIVE accounts recover at sign-in (auth.activation.ts) ──────

describe("stuck FREE tier", () => {
  async function makeAccount(opts: { plan?: "FREE" | "GOLD"; status?: "INACTIVE" | "CANCELLED"; emailVerified?: boolean; googleId?: string; isActive?: boolean } = {}) {
    const name = `stuck_${uniqueId()}`;
    const user = await prisma.user.create({
      data: {
        username: name,
        email: `${name}@tutelage.test`,
        displayName: "Stuck",
        password: await bcryptjs.hash("password123", 4),
        googleId: opts.googleId,
        isActive: opts.isActive ?? true,
        emailVerified: opts.emailVerified ?? true,
        subscription: { create: { plan: opts.plan ?? "FREE", status: opts.status ?? "INACTIVE" } },
        agreements: { create: { version: CURRENT_AGREEMENT.version } },
      },
    });
    createdUserIds.push(user.id);
    return user;
  }
  const signIn = (username: string) => request(app).post("/api/v1/auth/login").send({ username, password: "password123" });
  const statusOf = async (userId: string) => (await prisma.subscription.findUnique({ where: { userId } }))?.status;

  it("password login switches a verified FREE account back on", async () => {
    const u = await makeAccount();
    const res = await signIn(u.username);
    expect(res.status).toBe(200);
    expect(res.body.data.user.subscription).toEqual({ plan: "FREE", status: "ACTIVE" });
    expect(await statusOf(u.id)).toBe("ACTIVE");
  });

  it("Google login does the same for an already linked account", async () => {
    const googleId = `g_${uniqueId()}`;
    const u = await makeAccount({ googleId });
    const oldId = env.GOOGLE_CLIENT_ID;
    env.GOOGLE_CLIENT_ID = "test-google-client";
    const google = spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ aud: "test-google-client", email_verified: "true", sub: googleId, email: u.email, name: "Stuck" }),
    );
    try {
      const res = await request(app).post("/api/v1/auth/google").send({ idToken: "x".repeat(40) });
      expect(res.status).toBe(200);
      expect(res.body.data.user.subscription).toEqual({ plan: "FREE", status: "ACTIVE" });
    } finally {
      google.mockRestore();
      env.GOOGLE_CLIENT_ID = oldId;
    }
    expect(await statusOf(u.id)).toBe("ACTIVE");
  });

  it("never activates an unverified, banned, cancelled or paid-plan account", async () => {
    const unverified = await makeAccount({ emailVerified: false });
    const banned = await makeAccount({ isActive: false });
    const cancelled = await makeAccount({ status: "CANCELLED" });
    const gold = await makeAccount({ plan: "GOLD" });
    expect((await signIn(unverified.username)).status).toBe(403);
    expect((await signIn(banned.username)).status).toBe(403);
    expect((await signIn(cancelled.username)).status).toBe(200);
    expect((await signIn(gold.username)).status).toBe(200);
    expect(await Promise.all([unverified, banned, cancelled, gold].map((u) => statusOf(u.id)))).toEqual([
      "INACTIVE", "INACTIVE", "CANCELLED", "INACTIVE",
    ]);
  });
});

// ─── POST /auth/login ─────────────────────────────────────────────────────────

describe("POST /api/v1/auth/login", () => {
  it("200 — logs in a seeded user and returns tokens + user", async () => {
    const res = await request(app).post("/api/v1/auth/login").send(SEED.ali);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.message).toBe("Login successful");
    expect(typeof res.body.data.accessToken).toBe("string");
    expect(typeof res.body.data.refreshToken).toBe("string");
    // Expiries are reported and match the tokens' own `exp` claims.
    for (const kind of ["access", "refresh"] as const) {
      const { exp } = jwt.decode(res.body.data[`${kind}Token`]) as { exp: number };
      expect(new Date(res.body.data[`${kind}TokenExpiresAt`]).getTime()).toBe(exp * 1000);
    }
    expect(res.body.data.user.username).toBe("student_ali");
    expect(res.body.data.user.subscription).toEqual({ plan: "PREMIUM", status: "ACTIVE" });
    // Password must never leak
    expect(res.body.data.user).not.toHaveProperty("password");
  });

  it("400 — wrong password (generic message to prevent enumeration)", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ username: SEED.ali.username, password: "wrong-password" });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toBe("Invalid username or password");
  });

  it("400 — nonexistent username (same generic message)", async () => {
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ username: "no_such_user_xyz", password: "password123" });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Invalid username or password");
  });

  it("400 — Google-only account is told to use Google Sign-In", async () => {
    const user = await prisma.user.findUnique({ where: { id: googleOnlyUserId } });
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ username: user!.username, password: "anything" });

    expect(res.status).toBe(400);
    expect(res.body.message).toContain("Google Sign-In");
  });

  it("403 — deactivated account is blocked before password check", async () => {
    const user = await prisma.user.findUnique({ where: { id: inactiveUserId } });
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ username: user!.username, password: "password123" });

    expect(res.status).toBe(403);
    expect(res.body.message).toContain("deactivated");
  });

  it("403 — unverified email is blocked from logging in (only after correct password)", async () => {
    const uid = uniqueId();
    const pw = await bcryptjs.hash("password123", 10);
    const unverified = await prisma.user.create({
      data: {
        username: `unverif_${uid}`,
        email: `unverif_${uid}@tutelage.test`,
        displayName: "Unverified",
        authProvider: "LOCAL",
        password: pw,
        emailVerified: false,
      },
    });
    createdUserIds.push(unverified.id);

    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ username: unverified.username, password: "password123" });

    expect(res.status).toBe(403);
    expect(res.body.message).toContain("verify your email");
  });

  it("422 — missing password", async () => {
    const res = await request(app).post("/api/v1/auth/login").send({ username: "x" });

    expect(res.status).toBe(422);
    expect(res.body.success).toBe(false);
    expect(res.body.errors).toBeDefined();
  });
});

// ─── POST /auth/register ──────────────────────────────────────────────────────

describe("POST /api/v1/auth/register", () => {
  it("201 — creates a FREE/INACTIVE unverified account, returns the user but NO tokens", async () => {
    const uid = uniqueId();
    const body = {
      username: `newuser_${uid}`,
      email: `newuser_${uid}@tutelage.test`,
      password: "password123",
      displayName: "New User",
      acceptAgreement: true,
    };

    const res = await request(app).post("/api/v1/auth/register").send(body);

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    // data is the AuthUser directly — register no longer logs the user in
    expect(res.body.data.subscription).toEqual({ plan: "FREE", status: "INACTIVE" });
    expect(res.body.data.emailVerified).toBe(false);
    expect(res.body.data.accessToken).toBeUndefined();
    expect(res.body.data.refreshToken).toBeUndefined();

    const newId: string = res.body.data.id;
    createdUserIds.push(newId);

    // Verify the transaction created all four rows
    const [profile, subscription, metrics, agreement] = await Promise.all([
      prisma.learnerProfile.findUnique({ where: { userId: newId } }),
      prisma.subscription.findUnique({ where: { userId: newId } }),
      prisma.userMetrics.findUnique({ where: { userId: newId } }),
      prisma.userAgreement.findFirst({ where: { userId: newId } }),
    ]);
    expect(profile).not.toBeNull();
    expect(subscription?.status).toBe("INACTIVE");
    expect(metrics).not.toBeNull();
    // Terms-of-Service acceptance is recorded at registration
    expect(agreement).not.toBeNull();
  });

  it("409 — duplicate username", async () => {
    const res = await request(app).post("/api/v1/auth/register").send({
      username: SEED.admin.username, // already taken
      email: `dup_${uniqueId()}@tutelage.test`,
      password: "password123",
      displayName: "Dup",
      acceptAgreement: true,
    });

    expect(res.status).toBe(409);
    expect(res.body.message).toBe("Username is already taken");
  });

  it("409 — duplicate email", async () => {
    const res = await request(app).post("/api/v1/auth/register").send({
      username: `unique_${uniqueId()}`,
      email: "ali@tutelage.com", // seeded email
      password: "password123",
      displayName: "Dup Email",
      acceptAgreement: true,
    });

    expect(res.status).toBe(409);
    expect(res.body.message).toBe("Email is already registered");
  });

  it("422 — password too short / username invalid / email malformed", async () => {
    const res = await request(app).post("/api/v1/auth/register").send({
      username: "ab", // too short + ok chars
      email: "not-an-email",
      password: "short",
      displayName: "",
      acceptAgreement: true,
    });

    expect(res.status).toBe(422);
    expect(res.body.errors).toBeDefined();
  });

  it("422 — agreement not accepted (acceptAgreement missing/false)", async () => {
    const uid = uniqueId();
    const base = {
      username: `noagree_${uid}`,
      email: `noagree_${uid}@tutelage.test`,
      password: "password123",
      displayName: "No Agreement",
    };

    const missing = await request(app).post("/api/v1/auth/register").send(base);
    expect(missing.status).toBe(422);
    expect(missing.body.errors?.acceptAgreement).toBeDefined();

    const falseVal = await request(app)
      .post("/api/v1/auth/register")
      .send({ ...base, acceptAgreement: false });
    expect(falseVal.status).toBe(422);
  });
});

// ─── GET /auth/me ─────────────────────────────────────────────────────────────

describe("GET /api/v1/auth/me", () => {
  it("200 — returns the current user for a valid token", async () => {
    const { accessToken } = await login(SEED.yuki);
    const res = await request(app).get("/api/v1/auth/me").set("Authorization", `Bearer ${accessToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.username).toBe("student_yuki");
    expect(res.body.data.subscription).toEqual({ plan: "FREE", status: "ACTIVE" });
  });

  it("401 — no token", async () => {
    const res = await request(app).get("/api/v1/auth/me");
    expect(res.status).toBe(401);
    expect(res.body.message).toBe("Authentication required");
  });

  it("401 — expired token", async () => {
    const res = await request(app).get("/api/v1/auth/me").set("Authorization", `Bearer ${expiredToken()}`);
    expect(res.status).toBe(401);
    expect(res.body.message).toBe("Invalid or expired access token");
  });

  it("401 — token signed with the wrong secret", async () => {
    const res = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${wrongSecretToken()}`);
    expect(res.status).toBe(401);
    expect(res.body.message).toBe("Invalid or expired access token");
  });

  it("403 — token is valid but the account was deactivated after issuance", async () => {
    const token = signAccess({ sub: inactiveUserId, role: "STUDENT" });
    const res = await request(app).get("/api/v1/auth/me").set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(403);
    expect(res.body.message).toContain("deactivated");
  });

  it("404 — token is valid but the user no longer exists", async () => {
    const token = signAccess({ sub: NONEXISTENT_USER_ID, role: "ADMIN" });
    const res = await request(app).get("/api/v1/auth/me").set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(res.body.message).toBe("User not found");
  });
});

// ─── POST /auth/refresh ───────────────────────────────────────────────────────

describe("POST /api/v1/auth/refresh", () => {
  it("200 — exchanges a stored refresh token for a fresh access token", async () => {
    const { refreshToken } = await login(SEED.admin);
    const res = await request(app).post("/api/v1/auth/refresh").send({ refreshToken });

    expect(res.status).toBe(200);
    expect(typeof res.body.data.accessToken).toBe("string");
    const { exp } = jwt.decode(res.body.data.accessToken) as { exp: number };
    expect(new Date(res.body.data.accessTokenExpiresAt).getTime()).toBe(exp * 1000);
  });

  it("200 — a fresh refresh token is not rotated", async () => {
    const { refreshToken } = await login(SEED.admin);
    const res = await request(app).post("/api/v1/auth/refresh").send({ refreshToken });

    expect(res.status).toBe(200);
    expect(res.body.data.refreshToken).toBeUndefined();
    expect(res.body.data.refreshTokenExpiresAt).toBeUndefined();
  });

  it("200 — past half its lifetime the refresh token is rotated, old one kept for a short grace", async () => {
    const { refreshToken: oldToken } = await login(SEED.tutor);
    // Simulate an aged token: 5 minutes left of its lifetime.
    await prisma.refreshToken.update({
      where: { tokenHash: hashOtp(oldToken) },
      data: { expiresAt: new Date(Date.now() + 5 * 60 * 1000) },
    });

    const res = await request(app).post("/api/v1/auth/refresh").send({ refreshToken: oldToken });
    expect(res.status).toBe(200);
    const { refreshToken: newToken, refreshTokenExpiresAt } = res.body.data;
    expect(typeof newToken).toBe("string");
    expect(newToken).not.toBe(oldToken);

    // New token is stored with the expiry the client was told about.
    const stored = await prisma.refreshToken.findUnique({ where: { tokenHash: hashOtp(newToken) } });
    expect(stored?.expiresAt.toISOString()).toBe(refreshTokenExpiresAt);

    // Old token now dies within the 60s grace window (but still works right now,
    // so a second tab refreshing at the same moment is not signed out).
    const old = await prisma.refreshToken.findUnique({ where: { tokenHash: hashOtp(oldToken) } });
    expect(old!.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 60_000);
    expect((await request(app).post("/api/v1/auth/refresh").send({ refreshToken: oldToken })).status).toBe(200);

    // And the rotated token refreshes normally.
    expect((await request(app).post("/api/v1/auth/refresh").send({ refreshToken: newToken })).status).toBe(200);
  });

  it("401 — malformed refresh token", async () => {
    const res = await request(app).post("/api/v1/auth/refresh").send({ refreshToken: "not.a.jwt" });
    expect(res.status).toBe(401);
    expect(res.body.message).toBe("Invalid or expired refresh token");
  });

  it("401 — correctly signed but never stored server-side", async () => {
    const res = await request(app)
      .post("/api/v1/auth/refresh")
      .send({ refreshToken: signRefresh(NONEXISTENT_USER_ID) });

    expect(res.status).toBe(401);
    expect(res.body.message).toBe("Invalid or expired refresh token");
  });

  it("422 — missing refreshToken", async () => {
    const res = await request(app).post("/api/v1/auth/refresh").send({});
    expect(res.status).toBe(422);
  });
});

// ─── POST /auth/logout ────────────────────────────────────────────────────────

describe("POST /api/v1/auth/logout", () => {
  it("200 — revokes the refresh token (subsequent refresh fails)", async () => {
    const { refreshToken } = await login(SEED.tutor);

    const logoutRes = await request(app).post("/api/v1/auth/logout").send({ refreshToken });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.body.success).toBe(true);

    // The revoked token can no longer be refreshed — proves server-side revocation
    const refreshRes = await request(app).post("/api/v1/auth/refresh").send({ refreshToken });
    expect(refreshRes.status).toBe(401);
  });

  it("200 — unknown token is a no-op (does not error)", async () => {
    const res = await request(app)
      .post("/api/v1/auth/logout")
      .send({ refreshToken: signRefresh(NONEXISTENT_USER_ID) });
    expect(res.status).toBe(200);
  });

  it("422 — missing refreshToken", async () => {
    const res = await request(app).post("/api/v1/auth/logout").send({});
    expect(res.status).toBe(422);
  });
});

// ─── POST /auth/set-password (authenticated) ──────────────────────────────────

describe("POST /api/v1/auth/set-password", () => {
  it("401 — requires authentication", async () => {
    const res = await request(app).post("/api/v1/auth/set-password").send({ newPassword: "password123" });
    expect(res.status).toBe(401);
  });

  it("422 — password too short", async () => {
    const { accessToken } = await login(SEED.yuki);
    const res = await request(app)
      .post("/api/v1/auth/set-password")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ newPassword: "short" });
    expect(res.status).toBe(422);
  });

  it("409 — account already has a password", async () => {
    const { accessToken } = await login(SEED.ali);
    const res = await request(app)
      .post("/api/v1/auth/set-password")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({ newPassword: "password123" });

    expect(res.status).toBe(409);
    expect(res.body.message).toContain("already has a password");
  });

  it("200 — Google-only account can set a password", async () => {
    const token = signAccess({ sub: googleOnlyUserId, role: "STUDENT" });
    const res = await request(app)
      .post("/api/v1/auth/set-password")
      .set("Authorization", `Bearer ${token}`)
      .send({ newPassword: "brandNewPass123" });

    expect(res.status).toBe(200);
    const user = await prisma.user.findUnique({ where: { id: googleOnlyUserId }, select: { password: true } });
    expect(user?.password).toBeTruthy();
  });
});

// ─── POST /auth/link-google (authenticated) — validation only ─────────────────
// The success path verifies a real Google ID token (network + GOOGLE_CLIENT_ID),
// which is non-deterministic in CI, so we assert only the deterministic guards.

describe("POST /api/v1/auth/link-google", () => {
  it("401 — requires authentication", async () => {
    const res = await request(app).post("/api/v1/auth/link-google").send({ idToken: "x" });
    expect(res.status).toBe(401);
  });

  it("422 — missing idToken", async () => {
    const { accessToken } = await login(SEED.yuki);
    const res = await request(app)
      .post("/api/v1/auth/link-google")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({});
    expect(res.status).toBe(422);
  });
});

// ─── Validation-only coverage for email/Google endpoints ──────────────────────
// (success paths depend on Resend / Google config that may be absent in CI)

describe("POST /api/v1/auth/forgot-password & /google — validation", () => {
  it("422 — forgot-password with malformed email", async () => {
    const res = await request(app).post("/api/v1/auth/forgot-password").send({ email: "nope" });
    expect(res.status).toBe(422);
  });

  it("422 — reset-password with bad OTP shape", async () => {
    const res = await request(app)
      .post("/api/v1/auth/reset-password")
      .send({ email: "x@y.com", otp: "12", newPassword: "password123" });
    expect(res.status).toBe(422);
  });

  it("422 — google auth with missing idToken", async () => {
    const res = await request(app).post("/api/v1/auth/google").send({});
    expect(res.status).toBe(422);
  });
});

// ─── POST /auth/verify-email ──────────────────────────────────────────────────
// The OTP token is inserted directly via Prisma, so the full success path is
// deterministic without depending on the email service. OTPs are drawn from a
// sequential counter so each test's otpHash is unique (otpHash is @unique).

describe("POST /api/v1/auth/verify-email", () => {
  let otpCounter = 100000;
  const nextOtp = () => String(otpCounter++); // always a valid 6-digit numeric code

  /** Creates a FREE/INACTIVE unverified user + a verification token. */
  async function makeUnverifiedUserWithOtp(
    opts: { expiresAt?: Date; usedAt?: Date | null } = {},
  ): Promise<{ user: TestUser; otp: string }> {
    const otp = nextOtp();
    const user = await createTestUser({ status: "INACTIVE" });
    createdUserIds.push(user.id);
    await prisma.emailVerificationToken.create({
      data: {
        userId: user.id,
        otpHash: hashOtp(otp),
        expiresAt: opts.expiresAt ?? new Date(Date.now() + 60_000),
        usedAt: opts.usedAt ?? null,
      },
    });
    return { user, otp };
  }

  it("200 — valid OTP verifies the email, activates FREE, and returns tokens (logs in)", async () => {
    const { user, otp } = await makeUnverifiedUserWithOtp();
    const res = await request(app)
      .post("/api/v1/auth/verify-email")
      .send({ email: user.email, otp });

    expect(res.status).toBe(200);
    // data is now a LoginResponse: { user, accessToken, refreshToken }
    expect(res.body.data.user.emailVerified).toBe(true);
    expect(res.body.data.user.subscription).toEqual({ plan: "FREE", status: "ACTIVE" });
    expect(typeof res.body.data.accessToken).toBe("string");
    expect(typeof res.body.data.refreshToken).toBe("string");

    const [dbUser, sub, token] = await Promise.all([
      prisma.user.findUnique({ where: { id: user.id }, select: { emailVerified: true, emailVerifiedAt: true } }),
      prisma.subscription.findUnique({ where: { userId: user.id }, select: { status: true } }),
      prisma.emailVerificationToken.findUnique({ where: { otpHash: hashOtp(otp) }, select: { usedAt: true } }),
    ]);
    expect(dbUser?.emailVerified).toBe(true);
    expect(dbUser?.emailVerifiedAt).not.toBeNull();
    expect(sub?.status).toBe("ACTIVE");
    expect(token?.usedAt).not.toBeNull(); // single-use: consumed
  });

  it("409 — already-verified email is rejected (no tokens minted on replay)", async () => {
    const user = await createTestUser({ status: "ACTIVE" });
    createdUserIds.push(user.id);
    await prisma.user.update({
      where: { id: user.id },
      data: { emailVerified: true, emailVerifiedAt: new Date() },
    });

    const res = await request(app)
      .post("/api/v1/auth/verify-email")
      .send({ email: user.email, otp: "000000" });
    expect(res.status).toBe(409);
    expect(res.body.data).toBeNull();
  });

  it("400 — wrong OTP", async () => {
    const { user } = await makeUnverifiedUserWithOtp();
    const res = await request(app)
      .post("/api/v1/auth/verify-email")
      .send({ email: user.email, otp: "999999" });
    expect(res.status).toBe(400);
  });

  it("400 — expired OTP", async () => {
    const { user, otp } = await makeUnverifiedUserWithOtp({ expiresAt: new Date(Date.now() - 1000) });
    const res = await request(app)
      .post("/api/v1/auth/verify-email")
      .send({ email: user.email, otp });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("expired");
  });

  it("400 — already-used OTP", async () => {
    const { user, otp } = await makeUnverifiedUserWithOtp({ usedAt: new Date() });
    const res = await request(app)
      .post("/api/v1/auth/verify-email")
      .send({ email: user.email, otp });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("already been used");
  });

  it("400 — unknown email", async () => {
    const res = await request(app)
      .post("/api/v1/auth/verify-email")
      .send({ email: `nobody_${uniqueId()}@tutelage.test`, otp: "123456" });
    expect(res.status).toBe(400);
  });

  it("422 — malformed OTP", async () => {
    const res = await request(app)
      .post("/api/v1/auth/verify-email")
      .send({ email: "x@y.com", otp: "12" });
    expect(res.status).toBe(422);
  });

  it("422 — missing email", async () => {
    const res = await request(app).post("/api/v1/auth/verify-email").send({ otp: "123456" });
    expect(res.status).toBe(422);
  });
});

// ─── POST /auth/resend-verification ───────────────────────────────────────────
// Success path needs Resend configured (may be absent in CI), so we assert the
// endpoint never 500s: it returns 200 (sent / anti-enumeration) or 503 (email off).

describe("POST /api/v1/auth/resend-verification", () => {
  it("422 — malformed email", async () => {
    const res = await request(app).post("/api/v1/auth/resend-verification").send({ email: "nope" });
    expect(res.status).toBe(422);
  });

  it("200 or 503 — valid email never reveals whether it exists", async () => {
    const res = await request(app)
      .post("/api/v1/auth/resend-verification")
      .send({ email: `ghost_${uniqueId()}@tutelage.test` });
    expect([200, 503]).toContain(res.status);
  });
});

// ─── GET /auth/agreement & POST /auth/accept-agreement ────────────────────────
// The Terms-of-Service flow: register/seed records acceptance of the current
// version; a verified user with NO matching acceptance is blocked on login with
// `needsAgreement: true` and must re-accept via /accept-agreement.

describe("Terms of Service agreement", () => {
  /** Creates a verified, active, password-login user with NO agreement acceptance. */
  async function makeUserWithoutAgreement(): Promise<{ id: string; username: string }> {
    const uid = uniqueId();
    const pw = await bcryptjs.hash("password123", 10);
    const user = await prisma.user.create({
      data: {
        username: `noagr_${uid}`,
        email: `noagr_${uid}@tutelage.test`,
        displayName: "No Agreement",
        authProvider: "LOCAL",
        password: pw,
        emailVerified: true,
        emailVerifiedAt: new Date(),
        subscription: { create: { plan: "FREE", status: "ACTIVE" } },
      },
    });
    createdUserIds.push(user.id);
    return { id: user.id, username: user.username };
  }

  it("GET /auth/agreement — returns the current version + non-empty text", async () => {
    const res = await request(app).get("/api/v1/auth/agreement");

    expect(res.status).toBe(200);
    expect(typeof res.body.data.version).toBe("string");
    expect(res.body.data.version.length).toBeGreaterThan(0);
    expect(typeof res.body.data.text).toBe("string");
    expect(res.body.data.text.length).toBeGreaterThan(0);
  });

  it("login — 403 needsAgreement when the user has not accepted the current version", async () => {
    const user = await makeUserWithoutAgreement();
    const res = await request(app)
      .post("/api/v1/auth/login")
      .send({ username: user.username, password: "password123" });

    expect(res.status).toBe(403);
    expect(res.body.needsAgreement).toBe(true);
    expect(typeof res.body.agreementVersion).toBe("string");
    // No tokens leaked on a blocked login
    expect(res.body.data).toBeNull();
  });

  it("accept-agreement — records acceptance, returns tokens, and unblocks login", async () => {
    const user = await makeUserWithoutAgreement();

    const accept = await request(app)
      .post("/api/v1/auth/accept-agreement")
      .send({ username: user.username, password: "password123" });

    expect(accept.status).toBe(200);
    expect(typeof accept.body.data.accessToken).toBe("string");
    expect(typeof accept.body.data.refreshToken).toBe("string");

    const row = await prisma.userAgreement.findFirst({ where: { userId: user.id } });
    expect(row).not.toBeNull();

    // The same credentials now log in normally (no longer blocked)
    const login = await request(app)
      .post("/api/v1/auth/login")
      .send({ username: user.username, password: "password123" });
    expect(login.status).toBe(200);
    expect(typeof login.body.data.accessToken).toBe("string");
  });

  it("accept-agreement — 400 on wrong password (credentials re-checked)", async () => {
    const user = await makeUserWithoutAgreement();
    const res = await request(app)
      .post("/api/v1/auth/accept-agreement")
      .send({ username: user.username, password: "wrong-password" });

    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Invalid username or password");
  });

  it("accept-agreement — 422 on missing fields (neither credential variant)", async () => {
    // username without password fails the password variant; no idToken fails the Google variant
    const partial = await request(app).post("/api/v1/auth/accept-agreement").send({ username: "x" });
    expect(partial.status).toBe(422);

    const empty = await request(app).post("/api/v1/auth/accept-agreement").send({});
    expect(empty.status).toBe(422);
  });

  it("accept-agreement — idToken variant passes validation, reaches Google verify (401/503)", async () => {
    // A non-empty idToken satisfies the schema (no 422); the bogus token is then
    // rejected by Google verification (401), or 503 if GOOGLE_CLIENT_ID is unset in CI.
    const res = await request(app)
      .post("/api/v1/auth/accept-agreement")
      .send({ idToken: "not-a-real-google-token" });
    expect([401, 503]).toContain(res.status);
  });
});
