import type { Request } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import jwt from "jsonwebtoken";
import { env } from "../config/env.js";

const WINDOW_MS = 15 * 60 * 1000; // 15 minutes

// Signed-in users get their own, larger bucket: the dashboard polls while logs
// are being analysed, and users behind the same NAT/proxy shouldn't share one IP limit.
const AUTHENTICATED_LIMIT = 1000;
const ANONYMOUS_LIMIT = 100;

type RateLimitedRequest = Request & { rateLimitUserId?: string | null };

// Returns the user id from a valid bearer token, or null. Only tokens with a valid
// signature count, so a forged token can't be used to get a fresh bucket.
function getAuthenticatedUserId(req: RateLimitedRequest): string | null {
  if (req.rateLimitUserId !== undefined) return req.rateLimitUserId;

  let userId: string | null = null;
  const header = req.headers.authorization;

  if (header?.startsWith("Bearer ")) {
    try {
      const decoded = jwt.verify(header.slice(7), env.jwtSecret) as { userId?: string };
      userId = typeof decoded.userId === "string" ? decoded.userId : null;
    } catch {
      userId = null;
    }
  }

  req.rateLimitUserId = userId;
  return userId;
}

export const globalRateLimit = rateLimit({
  windowMs: WINDOW_MS,

  limit: (req) =>
    getAuthenticatedUserId(req as RateLimitedRequest) ? AUTHENTICATED_LIMIT : ANONYMOUS_LIMIT,

  keyGenerator: (req) => {
    const userId = getAuthenticatedUserId(req as RateLimitedRequest);
    return userId ? `user:${userId}` : `ip:${ipKeyGenerator(req.ip ?? "")}`;
  },

  message: {
    message: "Too many requests, please try again later",
  },

  standardHeaders: true,

  legacyHeaders: false,
});

export const authRateLimit = rateLimit({
  windowMs: 60 * 1000, // 1 minute

  limit: 5,

  message: {
    message: "Too many login attempts, please try again later",
  },

  standardHeaders: true,

  legacyHeaders: false,
});
