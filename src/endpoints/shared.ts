import { APIError } from "better-auth/api";
import { type Resolved, resolveOptions } from "../engine/evaluate";
import { errorStatus, NUDGE_ERROR_CODES, type NudgeErrorCode } from "../errors";
import type { NudgeOptions } from "../types";
import { type AuthSecrets, linkSecret, linkSecrets, verifyUnsubscribe } from "../unsubscribe";

/**
 * An error answered as `{ message, code }` (Better Auth's own shape) with the code's status.
 * @param code - The stable code.
 * @param error - The sentence sent as `message` (default: the code's own, optional).
 * @returns The error to throw.
 */
export const refuse = (code: NudgeErrorCode, error: string = NUDGE_ERROR_CODES[code].message) =>
  new APIError(errorStatus(code), { message: error, code });

/**
 * Reads a required, non-empty string from a request.
 * @param v - The value.
 * @param name - Its name, for the 400 sentence.
 * @returns The string.
 * @throws A 400 `{ error: "<name> is required" }` otherwise.
 */
export const text = (v: unknown, name: string) => {
  if (typeof v !== "string" || !v) throw refuse("INVALID_INPUT", `${name} is required`);
  return v;
};

// Better Auth's public fallback when no secret is set (`DEFAULT_SECRET` in better-auth 1.7, not exported).
const BETTER_AUTH_DEFAULT_SECRET = "better-auth-secret-12345678901234567890";

/** The part of Better Auth's context the startup checks read (the same at `init` and in a request). */
export interface AuthConfig {
  secret: string;
  options: { plugins?: ReadonlyArray<{ id: string }> | undefined };
}

/**
 * What keeps the plugin from working with this Better Auth instance, found only once Better Auth is built. The plugin
 * then turns its own features off (runs, previews and email links answer `NUDGE_DISABLED`) instead of throwing in
 * `init`, which would take every Better Auth request down with it, sign-in included.
 * @param options - The nudge options.
 * @param auth - Better Auth's context (`init`'s argument or `ctx.context`).
 * @returns The sentence that says what to change, or undefined when the plugin can run.
 */
export function configProblem(options: NudgeOptions, auth: AuthConfig): string | undefined {
  // Without its own secret the plugin derives the link key from Better Auth's: it must be usable too.
  if (options.secret === undefined) {
    if (typeof auth.secret !== "string" || auth.secret.length < 32)
      return "set Better Auth's secret (BETTER_AUTH_SECRET, 32+ characters) or nudge's secret option";
    // Anyone can read the default in Better Auth's source and forge unsubscribe links with it.
    if (auth.secret === BETTER_AUTH_DEFAULT_SECRET)
      return "Better Auth runs on its public default secret: set BETTER_AUTH_SECRET (32+ random characters) or nudge's secret option";
  }
  if (
    options.sequences.some((s) => s.scope === "organization") &&
    !auth.options.plugins?.some((p) => p.id === "organization")
  )
    return "organization sequences need Better Auth's organization plugin in plugins";
  return undefined;
}

/**
 * Refuses a request with `NUDGE_DISABLED` while `configProblem` finds one.
 * @param options - The nudge options.
 * @param auth - Better Auth's context.
 * @throws A 503 `{ error, code: "NUDGE_DISABLED" }` naming the problem.
 */
function assertEnabled(options: NudgeOptions, auth: AuthConfig) {
  const problem = configProblem(options, auth);
  if (problem) throw refuse("NUDGE_DISABLED", `better-nudge is disabled: ${problem}`);
}

/**
 * Resolves the options at request time: appUrl defaults to the origin of Better Auth's baseURL, without a trailing
 * slash either way, and the link key to one derived from Better Auth's secret.
 * @param options - The nudge options.
 * @param ctx - The endpoint context (only its Better Auth context is read).
 * @returns The resolved options and Better Auth's base path.
 * @throws `NUDGE_DISABLED` when `configProblem` finds one; Error when there is neither appUrl nor a baseURL.
 */
export async function resolveRequest(
  options: NudgeOptions,
  ctx: { context: AuthConfig & { baseURL: string; options: { basePath?: string } } },
): Promise<Resolved & { basePath: string }> {
  assertEnabled(options, ctx.context);
  const appUrl = options.appUrl ?? (ctx.context.baseURL ? new URL(ctx.context.baseURL).origin : "");
  if (!appUrl) throw new Error("nudge needs appUrl or a Better Auth baseURL");
  return {
    ...resolveOptions(options, appUrl.replace(/\/+$/, ""), await linkSecret(options.secret, ctx.context.secret)),
    basePath: ctx.context.options.basePath ?? "/api/auth",
  };
}

/**
 * Reads the token of an email link, checked against every key it may have been signed with (see `linkSecrets`).
 * @param options - The nudge options.
 * @param ctx - The endpoint context (only Better Auth's secrets are read).
 * @param token - The `?t=` of the link.
 * @returns The user and scope, or null when the token is malformed, forged or signed with a secret no longer set.
 * @throws `NUDGE_DISABLED` when `configProblem` finds one.
 */
export async function verifyLink(options: NudgeOptions, ctx: { context: AuthSecrets & AuthConfig }, token: string) {
  assertEnabled(options, ctx.context);
  return verifyUnsubscribe(await linkSecrets(options.secret, ctx.context), token);
}
