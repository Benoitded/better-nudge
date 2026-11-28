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
 * The run endpoints: the cron route (GET or POST /nudge/run, `Authorization: Bearer <cronSecret>`, no body) and the
 * same run for the server's own code (`auth.api.nudgeRun()`, no URL, no header).
 * @param options - The nudge options.
 * @returns The endpoints, keyed as they appear on `auth.api`.
 */
export function runEndpoints(options: NudgeOptions) {
  return {
    nudgeCron: createAuthEndpoint("/nudge/run", { method: ["GET", "POST"] }, async (ctx) => {
      if (!options.cronSecret) throw refuse("UNAUTHORIZED", "cron route disabled: set cronSecret");
      const header = ctx.headers?.get("authorization") ?? "";
      const [scheme, token] = header.split(/ (.*)/s);
      if (scheme?.toLowerCase() !== "bearer" || !token || !safeEqual(token, options.cronSecret)) {
        throw refuse("UNAUTHORIZED", "unauthorized");
      }
      return runNudges(createStore(ctx.context.adapter), resolveRequest(options, ctx));
    }),
    nudgeRun: createAuthEndpoint.serverOnly({ method: "POST" }, async (ctx) =>
      runNudges(createStore(ctx.context.adapter), resolveRequest(options, ctx)),
    ),
  };
}
