import { isIP } from "node:net";
import type { Request, Response, NextFunction } from "express";
import { env } from "../config/env.ts";

/**
 * Makes `req.ip` the visitor's own address, for rate limits, logs and the address kept
 * with an accepted agreement.
 *
 * Render has Cloudflare plus its own proxy in front of the app, so Express's `trust proxy`
 * hop count landed on a Cloudflare address: strangers shared a limit, and one visitor was
 * spread over several. Cloudflare sends the visitor's address in `CF-Connecting-IP` and
 * refuses requests that arrive with that header already set, so a visitor can't fake it.
 *
 * Only on Render (it sets RENDER=true itself): anywhere else a client could send the header.
 */
export function realIp(req: Request, _res: Response, next: NextFunction): void {
  const visitor = req.get("cf-connecting-ip")?.trim();
  if (env.RENDER === "true" && visitor && isIP(visitor)) {
    Object.defineProperty(req, "ip", { value: visitor, configurable: true, enumerable: true });
  }
  next();
}
