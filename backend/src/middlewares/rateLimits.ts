import rateLimit, { type Options } from "express-rate-limit";
import type { Request, Response } from "express";
import { env } from "../config/env.ts";
import { waitText } from "../utils/retryAfter.ts";
import {
  bearerOwner,
  byAddress,
  byBearer,
  byEmail,
  byRefreshToken,
  byUser,
  byUsernameAndAddress,
} from "./rateLimitKeys.ts";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/**
 * 429 handler for one limiter: says what was limited and how long to wait, via the
 * `Retry-After` header (seconds), a `retryAfter` body field, and the message text.
 */
const limited = (what: string) => (req: Request, res: Response) => {
  const resetTime = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime;
  const retryAfter = Math.max(1, Math.ceil(((resetTime?.getTime() ?? Date.now() + MINUTE) - Date.now()) / 1000));
  res.set("Retry-After", String(retryAfter));
  res.status(429).json({
    success: false,
    message: `${what} Please try again in ${waitText(retryAfter)}.`,
    data: null,
    retryAfter,
  });
};

interface Limit {
  windowMs: number;
  limit: Options["limit"];
  /** Who the request is counted against — see rateLimitKeys.ts. */
  by: (req: Request) => string;
  message: string;
  /** Count only refused requests, so people who get it right never use up the limit. */
  failuresOnly?: boolean;
  /** A path this limit leaves out. */
  except?: string;
}

// Active in production only. In development and test, all limiters are no-ops.
// If you ever scale to multiple server processes, replace the default in-memory
// store with rate-limit-redis so all processes share quota state.
const limiter = ({ windowMs, limit, by, message, failuresOnly = false, except }: Limit) =>
  rateLimit({
    windowMs,
    limit,
    keyGenerator: by,
    skipSuccessfulRequests: failuresOnly,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skip: (req) => env.NODE_ENV !== "production" || req.path === except,
    handler: limited(message),
  });

// ── Signing in and signing up ─────────────────────────────────────────────────
// Two limits together: a tight one per account or email stops guessing, and a wide one per
// address stops one visitor going through many accounts. The wide one leaves room for a
// whole class on one Wi-Fi. It runs first, so blocked requests never reach the second.

const TOO_MANY_SIGN_INS = "Too many sign-in attempts.";

const signInAddressLimiter = limiter({ windowMs: 15 * MINUTE, limit: 100, by: byAddress, failuresOnly: true, message: TOO_MANY_SIGN_INS });

export const loginLimiter = [
  signInAddressLimiter,
  limiter({ windowMs: 15 * MINUTE, limit: 10, by: byUsernameAndAddress, failuresOnly: true, message: TOO_MANY_SIGN_INS }),
];

// A Google token can't be guessed, so there is no account to protect here.
export const googleAuthLimiter = signInAddressLimiter;

export const changePasswordLimiter = limiter({
  windowMs: 15 * MINUTE, limit: 10, by: byUser, failuresOnly: true, message: "Too many password attempts.",
});

export const registerLimiter = limiter({ windowMs: HOUR, limit: 60, by: byAddress, message: "Too many sign-up attempts." });

// The sign-up form asks each time someone pauses while typing a username.
export const usernameCheckLimiter = limiter({ windowMs: MINUTE, limit: 300, by: byAddress, message: "Too many username checks." });

// ── Codes by email ────────────────────────────────────────────────────────────

const codeEmailsAddressLimiter = limiter({ windowMs: HOUR, limit: 60, by: byAddress, message: "Too many code requests." });

export const forgotPasswordLimiter = [
  codeEmailsAddressLimiter,
  limiter({ windowMs: HOUR, limit: 5, by: byEmail, message: "Too many password reset requests." }),
];

export const resendVerificationLimiter = [
  codeEmailsAddressLimiter,
  limiter({ windowMs: HOUR, limit: 5, by: byEmail, message: "Too many verification code requests." }),
];

const codeGuessAddressLimiter = limiter({ windowMs: 15 * MINUTE, limit: 100, by: byAddress, failuresOnly: true, message: "Too many code attempts." });

export const resetPasswordLimiter = [
  codeGuessAddressLimiter,
  limiter({ windowMs: 15 * MINUTE, limit: 10, by: byEmail, failuresOnly: true, message: "Too many password reset attempts." }),
];

export const verifyEmailLimiter = [
  codeGuessAddressLimiter,
  limiter({ windowMs: 15 * MINUTE, limit: 10, by: byEmail, failuresOnly: true, message: "Too many verification attempts." }),
];

export const refreshTokenLimiter = limiter({ windowMs: 15 * MINUTE, limit: 30, by: byRefreshToken, message: "Too many session refreshes." });

// ── Per user (these run after `authenticate`) ─────────────────────────────────

export const createSessionLimiter = limiter({ windowMs: HOUR, limit: 20, by: byUser, message: "You're starting sessions too quickly." });

export const sendMessageLimiter = limiter({ windowMs: MINUTE, limit: 10, by: byUser, message: "You're sending messages too quickly." });

export const sendVoiceMessageLimiter = limiter({ windowMs: MINUTE, limit: 5, by: byUser, message: "You're sending voice messages too quickly." });

// A live call saves a turn each time someone stops talking; quick back-and-forth runs
// well past the typed-message limit.
export const liveTurnLimiter = limiter({
  windowMs: MINUTE, limit: 30, by: byUser, message: "You're talking faster than we can save. Please slow down a little.",
});

export const avatarUploadLimiter = limiter({ windowMs: HOUR, limit: 10, by: byUser, message: "Too many photo uploads." });

export const taskUploadLimiter = limiter({ windowMs: HOUR, limit: 60, by: byUser, message: "Too many file uploads." });

// Fans out to 5 DB queries per request. The header palette debounces at 250ms, so
// 30/min comfortably covers active typing while capping abuse.
export const searchLimiter = limiter({ windowMs: MINUTE, limit: 30, by: byUser, message: "Too many searches." });

// ── Global fallback — last-resort DDoS protection ─────────────────────────────
// Runs before `authenticate`, so it reads the token itself. Signed-in people are counted one
// by one; everyone else by address, with room for a class signing up together and for the
// website's server, which loads public pages for every visitor.

export const globalLimiter = limiter({
  windowMs: 15 * MINUTE,
  limit: (req) => (bearerOwner(req) ? 1000 : 2000),
  by: byBearer,
  message: "Too many requests.",
  // Has its own limit per person; the body isn't parsed yet here, so it would count by address.
  except: "/api/v1/auth/refresh",
});
