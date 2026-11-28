import { createAuthEndpoint } from "better-auth/api";
import { runNudges } from "../engine/run";
import { createStore } from "../store";
import type { NudgeOptions } from "../types";
import { refuse, resolveRequest } from "./shared";

/**
 * Compares two strings in constant time over their UTF-8 bytes (no node:crypto, so it runs on edge runtimes).
 * @param a - The first string.
 * @param b - The second string.
 * @returns True when equal.
 */
function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/**
 * The cron endpoint: POST /nudge/run with `Authorization: Bearer <secret>`.
 * @param options - The nudge options.
 * @returns The endpoints, keyed as they appear on `auth.api`.
 */
export function runEndpoints(options: NudgeOptions) {
  return {
    nudgeRun: createAuthEndpoint("/nudge/run", { method: "POST" }, async (ctx) => {
      const header = ctx.headers?.get("authorization") ?? "";
      const [scheme, token] = header.split(/ (.*)/s);
      if (scheme?.toLowerCase() !== "bearer" || !token || !safeEqual(token, options.secret)) {
        throw refuse("UNAUTHORIZED", "unauthorized");
      }
      return runNudges(createStore(ctx.context.adapter), resolveRequest(options, ctx));
    }),
  };
}
