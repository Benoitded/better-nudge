import { APIError } from "better-auth/api";
import { type Resolved, resolveOptions } from "../engine/evaluate";
import type { NudgeOptions } from "../types";

/**
 * An error answered as `{ error }` with its status.
 * @param status - The HTTP status name.
 * @param error - The sentence sent as `error`.
 * @returns The error to throw.
 */
export const refuse = (
  status: "BAD_REQUEST" | "UNAUTHORIZED" | "FORBIDDEN" | "NOT_FOUND" | "UNPROCESSABLE_ENTITY" | "BAD_GATEWAY",
  error: string,
) => new APIError(status, { error });

/**
 * Reads a required, non-empty string from a request.
 * @param v - The value.
 * @param name - Its name, for the 400 sentence.
 * @returns The string.
 * @throws A 400 `{ error: "<name> is required" }` otherwise.
 */
export const text = (v: unknown, name: string) => {
  if (typeof v !== "string" || !v) throw refuse("BAD_REQUEST", `${name} is required`);
  return v;
};

/**
 * Resolves the options at request time: appUrl defaults to the origin of Better Auth's baseURL, without a trailing
 * slash either way.
 * @param options - The nudge options.
 * @param ctx - The endpoint context (only its Better Auth context is read).
 * @returns The resolved options and Better Auth's base path.
 * @throws Error when there is neither appUrl nor a baseURL.
 */
export function resolveRequest(
  options: NudgeOptions,
  ctx: { context: { baseURL: string; options: { basePath?: string } } },
): Resolved & { basePath: string } {
  const appUrl = options.appUrl ?? (ctx.context.baseURL ? new URL(ctx.context.baseURL).origin : "");
  if (!appUrl) throw new Error("nudge needs appUrl or a Better Auth baseURL");
  return {
    ...resolveOptions(options, appUrl.replace(/\/+$/, "")),
    basePath: ctx.context.options.basePath ?? "/api/auth",
  };
}
