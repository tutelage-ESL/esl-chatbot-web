import { ipKeyGenerator } from "express-rate-limit";
import type { Request } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env.ts";

/**
 * Who a request is counted against. A class shares one Wi-Fi address, and the website's
 * server calls the API for everybody from its own, so an address alone is only used when
 * nothing better says who is asking.
 */

/** The visitor's address (see realIp.ts). ipKeyGenerator groups an IPv6 network into one key. */
export const byAddress = (req: Request): string => `ip:${ipKeyGenerator(req.ip ?? "unknown")}`;

/** For routes behind `authenticate`. */
export const byUser = (req: Request): string => (req.user ? `user:${req.user.id}` : byAddress(req));

/**
 * The owner of a token we signed. Expired ones count too: the owner is still certain, and
 * a page reload sends one just before it refreshes. This only picks a counter; it never
 * lets anyone in.
 */
function tokenOwner(token: unknown, secret: string): string | null {
  if (typeof token !== "string") return null;
  try {
    const { sub } = jwt.verify(token, secret, { ignoreExpiration: true }) as { sub?: unknown };
    return typeof sub === "string" ? sub : null;
  } catch {
    return null;
  }
}

/** The signed-in user, before `authenticate` has run. */
export function bearerOwner(req: Request): string | null {
  const header = req.headers.authorization;
  return header?.startsWith("Bearer ") ? tokenOwner(header.slice(7), env.JWT_ACCESS_SECRET) : null;
}

export const byBearer = (req: Request): string => {
  const owner = bearerOwner(req);
  return owner ? `user:${owner}` : byAddress(req);
};

export const byRefreshToken = (req: Request): string => {
  const owner = tokenOwner(req.body?.refreshToken, env.JWT_REFRESH_SECRET);
  return owner ? `user:${owner}` : byAddress(req);
};

function bodyText(req: Request, field: string): string | null {
  const value: unknown = req.body?.[field];
  return typeof value === "string" && value.trim() ? value.trim().toLowerCase().slice(0, 254) : null;
}

/** One account from one address, so a stranger can't lock the owner out from elsewhere. */
export const byUsernameAndAddress = (req: Request): string =>
  `${byAddress(req)}|${bodyText(req, "username") ?? ""}`;

/** One email from anywhere: a 6-digit code must not get extra guesses from extra addresses. */
export const byEmail = (req: Request): string => {
  const email = bodyText(req, "email");
  return email ? `email:${email}` : byAddress(req);
};
