import { createAuthEndpoint } from "better-auth/api";
import { escapeHtml as esc } from "../render";
import { createStore } from "../store";
import type { NudgeOptions } from "../types";
import { verifyUnsubscribe } from "../unsubscribe";
import { resolveRequest } from "./shared";

const CSS = `body{font:16px/1.5 system-ui,sans-serif;max-width:28rem;margin:12vh auto;padding:0 1rem;color:#111;background:#fff}
button{font:inherit;padding:.5rem 1rem;margin-top:1rem;cursor:pointer}label{display:block}
@media(prefers-color-scheme:dark){body{color:#eee;background:#111}}`;

const page = (status: number, message: string, form = "") =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Unsubscribe</title><style>${CSS}</style></head><body><h1>Unsubscribe</h1><p>${esc(message)}</p>${form}</body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8" } },
  );

const invalid = () => page(400, "This unsubscribe link is invalid or incomplete.");

/**
 * The unsubscribe page and its POST. Both are authorized by the signed token alone.
 * The POST is sent by mail clients (RFC 8058) with no cookie and no Origin: Better Auth only
 * checks the origin of requests that carry cookies, so it lets them through.
 * @param options - The nudge options (secret, redirectTo).
 * @returns The endpoints, keyed as they appear on `auth.api`.
 */
export function unsubscribeEndpoints(options: NudgeOptions) {
  return {
    nudgeUnsubscribePage: createAuthEndpoint(
      "/nudge/unsubscribe",
      { method: "GET", metadata: { $Infer: { query: {} as { t?: string } } } },
      async (ctx) => {
        const t = String((ctx.query as { t?: string } | undefined)?.t ?? "");
        if (!(await verifyUnsubscribe(options.secret, t))) return invalid();
        const redirectTo = options.unsubscribe?.redirectTo;
        if (redirectTo) {
          // Keeps any query string redirectTo already has; a relative redirectTo is resolved against appUrl.
          const location = new URL(redirectTo, resolveRequest(options, ctx).appUrl);
          location.searchParams.set("t", t);
          return new Response(null, { status: 302, headers: { location: location.toString() } });
        }
        // Relative: the form posts back to this very page, whatever host or proxy served it.
        const action = `?t=${encodeURIComponent(t)}`;
        return page(
          200,
          "Stop receiving these emails?",
          `<form method="POST" action="${esc(action)}"><label><input type="checkbox" name="scope" value="all"> Unsubscribe from all emails</label><button type="submit">Unsubscribe</button></form>`,
        );
      },
    ),

    nudgeUnsubscribe: createAuthEndpoint(
      "/nudge/unsubscribe",
      {
        method: "POST",
        // RFC 8058 says one-click POSTs SHOULD be multipart/form-data and MAY be urlencoded; the page's form is urlencoded.
        metadata: {
          allowedMediaTypes: ["application/x-www-form-urlencoded", "multipart/form-data"],
          $Infer: { query: {} as { t?: string } },
        },
      },
      async (ctx) => {
        const t = String((ctx.query as { t?: string } | undefined)?.t ?? "");
        const token = await verifyUnsubscribe(options.secret, t);
        if (!token) return invalid();
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        // A mail client's one-click (RFC 8058) cannot ask which list: it unsubscribes from all marketing.
        // The page sends the token's sequence, or "all" when its checkbox is ticked.
        const oneClick = body["List-Unsubscribe"] === "One-Click";
        const scope = oneClick || body.scope === "all" ? "all" : token.scope;
        // A deleted user has nothing left to send to (and the foreign key would refuse the row).
        const user = await ctx.context.adapter.findOne({
          model: "user",
          where: [{ field: "id", value: token.userId }],
        });
        if (user)
          await createStore(ctx.context.adapter).unsubscribe(token.userId, scope, oneClick ? "one_click" : "user");
        return page(200, "You are unsubscribed.");
      },
    ),
  };
}
