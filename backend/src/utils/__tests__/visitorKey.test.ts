import { describe, expect, it } from "bun:test";
import jwt from "jsonwebtoken";
import type { Request } from "express";
import { env } from "../../config/env.ts";
import { visitorKey } from "../../middlewares/rateLimits.ts";

const req = (token?: string, body?: unknown) =>
  ({ ip: "10.0.0.1", headers: token ? { authorization: `Bearer ${token}` } : {}, body }) as unknown as Request;
const access = (sub: string, expiresIn: number, secret = env.JWT_ACCESS_SECRET) => jwt.sign({ sub }, secret, { expiresIn });

describe("visitorKey", () => {
  it("counts signed-in visitors one by one, even behind the same IP", () => {
    expect(visitorKey(req(access("a", 60)))).toBe("user:a");
    expect(visitorKey(req(access("b", 60)))).toBe("user:b");
    expect(visitorKey(req(access("a", -60)))).toBe("user:a"); // expired: about to be refreshed
  });

  it("counts a token refresh for the token's user", () => {
    const refreshToken = jwt.sign({ sub: "a" }, env.JWT_REFRESH_SECRET, { expiresIn: 60 });
    expect(visitorKey(req(undefined, { refreshToken }))).toBe("user:a");
  });

  it("counts guests and forged tokens by IP", () => {
    expect(visitorKey(req())).toBe("10.0.0.1");
    expect(visitorKey(req(access("a", 60, "not-our-secret")))).toBe("10.0.0.1");
    expect(visitorKey(req(undefined, { refreshToken: "junk" }))).toBe("10.0.0.1");
  });
});
