import { createAuthEndpoint } from "better-auth/api";
import { escapeHtml as esc } from "../render";
import { createStore } from "../store";
import type { NudgeOptions } from "../types";
import { verifyUnsubscribe } from "../unsubscribe";
import { listedSequences } from "./preferences";
import { resolveRequest } from "./shared";

const CSS = `body{font:16px/1.5 system-ui,sans-serif;max-width:28rem;margin:12vh auto;padding:0 1rem;color:#111;background:#fff}
button{font:inherit;padding:.5rem 1rem;margin-top:1rem;cursor:pointer}label{display:block;padding:.4rem 0}small{display:block;opacity:.7}
@media(prefers-color-scheme:dark){body{color:#eee;background:#111}}`;

const TEXT = {
  en: {
    title: "Unsubscribe",
    ask: "Stop receiving these emails?",
    all: "Unsubscribe from all emails",
    button: "Unsubscribe",
    done: "You are unsubscribed.",
    invalid: "This unsubscribe link is invalid or incomplete.",
    choose: "Or choose what you receive",
    save: "Save my choices",
    saved: "Your choices are saved.",
    off: "Turned off. Sign in to your account to turn it back on.",
    suppressed: "This address no longer receives our emails.",
  },
  fr: {
    title: "Se désabonner",
    ask: "Ne plus recevoir ces emails ?",
    all: "Ne plus recevoir aucune relance",
    button: "Se désabonner",
    done: "Votre désabonnement est enregistré.",
    invalid: "Ce lien de désabonnement est invalide ou incomplet.",
    choose: "Ou choisissez ce que vous recevez",
    save: "Enregistrer mes choix",
    saved: "Vos choix sont enregistrés.",
    off: "Désactivée. Connectez-vous à votre compte pour la réactiver.",
    suppressed: "Cette adresse ne reçoit plus nos emails.",
  },
};

/**
 * The unsubscribe page and its POSTs. Both are authorized by the signed token alone.
 * The POST is sent by mail clients (RFC 8058) with no cookie and no Origin: Better Auth only
 * checks the origin of requests that carry cookies, so it lets them through.
 * @param options - The nudge options (secret, redirectTo, locale).
 * @returns The endpoints, keyed as they appear on `auth.api`.
 */
export function unsubscribeEndpoints(options: NudgeOptions) {
  const locale = options.unsubscribe?.locale ?? "en";
  const tx = TEXT[locale];
  const page = (status: number, message: string, form = "") =>
    new Response(
      `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(tx.title)}</title><style>${CSS}</style></head><body><h1>${esc(tx.title)}</h1><p>${esc(message)}</p>${form}</body></html>`,
      { status, headers: { "content-type": "text/html; charset=utf-8" } },
    );
  const invalid = () => page(400, tx.invalid);

  return {
    nudgeUnsubscribePage: createAuthEndpoint(
      "/nudge/unsubscribe",
      { method: "GET", metadata: { $Infer: { query: {} as { t?: string } } } },
      async (ctx) => {
        const t = String((ctx.query as { t?: string } | undefined)?.t ?? "");
        const token = await verifyUnsubscribe(options.secret, t);
        if (!token) return invalid();
        const redirectTo = options.unsubscribe?.redirectTo;
        if (redirectTo) {
          // Keeps any query string redirectTo already has; a relative redirectTo is resolved against appUrl.
          const location = new URL(redirectTo, resolveRequest(options, ctx).appUrl);
          location.searchParams.set("t", t);
          return new Response(null, { status: 302, headers: { location: location.toString() } });
        }
        const store = createStore(ctx.context.adapter);
        if (!(await store.getUser(token.userId))) return invalid();
        const [modes, rows] = await Promise.all([store.getModes(), store.listUnsubscribes(token.userId)]);
        const scopes = new Set(rows.map((r) => r.scope));
        if (scopes.has("suppressed")) return page(200, tx.suppressed);
        // Already off for everything: the token may not turn anything back on, so there is nothing left to choose.
        if (scopes.has("all")) return page(200, tx.done);
        // Relative: the forms post back to this very page, whatever host or proxy served it.
        const action = `?t=${encodeURIComponent(t)}`;
        const all = `<form method="POST" action="${esc(action)}"><label><input type="checkbox" name="scope" value="all"> ${esc(tx.all)}</label><button type="submit">${esc(tx.button)}</button></form>`;
        const listed = listedSequences(options, modes);
        if (listed.length === 0) return page(200, tx.ask, all);
        // A checked box is a list the person keeps; the form can only turn lists off, never on (the token may be forwarded).
        const boxes = listed
          .map((s) => {
            const on = !scopes.has(s.id);
            return `<label><input type="checkbox" name="keep:${esc(s.id)}" value="1"${on ? " checked" : " disabled"}> ${esc(s.label ?? s.id)}${s.description ? `<small>${esc(s.description)}</small>` : ""}${on ? "" : `<small>${esc(tx.off)}</small>`}</label>`;
          })
          .join("");
        const choices = `<h2>${esc(tx.choose)}</h2><form method="POST" action="${esc(`unsubscribe/choices${action}`)}">${boxes}<button type="submit">${esc(tx.save)}</button></form>`;
        return page(200, tx.ask, all + choices);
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
        return page(200, tx.done);
      },
    ),

    // The page's per-sequence form: every listed sequence whose box is not posted checked gets turned off.
    nudgeUnsubscribeChoices: createAuthEndpoint(
      "/nudge/unsubscribe/choices",
      {
        method: "POST",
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
        const store = createStore(ctx.context.adapter);
        if (!(await store.getUser(token.userId))) return invalid();
        const scopes = new Set((await store.listUnsubscribes(token.userId)).map((r) => r.scope));
        if (scopes.has("suppressed")) return page(200, tx.suppressed);
        // With "all" off, per-sequence rows would change nothing now and silently stay after a resubscribe.
        if (scopes.has("all")) return page(200, tx.done);
        for (const s of listedSequences(options, await store.getModes()))
          if (body[`keep:${s.id}`] === undefined) await store.unsubscribe(token.userId, s.id, "user");
        return page(200, tx.saved);
      },
    ),
  };
}
