import { createAuthEndpoint } from "better-auth/api";
import { escapeHtml as esc } from "../render";
import { createStore } from "../store";
import type { NudgeOptions } from "../types";
import { listedSequences } from "./preferences";
import { resolveRequest, verifyLink } from "./shared";

// Self-contained on purpose: no external font, script or image, so the page opens the same from any mail client.
const CSS = `:root{color-scheme:light dark;--bg:#f6f6f7;--card:#fff;--fg:#18181b;--muted:#6b6b74;--line:#e4e4e8;--btn:#18181b;--btn-fg:#fff;--focus:#2f6bdf}
@media(prefers-color-scheme:dark){:root{--bg:#0c0c0e;--card:#161618;--fg:#ececf0;--muted:#9a9aa4;--line:#2a2a30;--btn:#ececf0;--btn-fg:#161618;--focus:#7aa2ff}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;padding:12vh 16px 48px;background:var(--bg);color:var(--fg);font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:26rem;margin:0 auto;padding:28px;background:var(--card);border:1px solid var(--line);border-radius:12px}
h1{margin:0 0 6px;font-size:20px;font-weight:600;letter-spacing:-.01em;text-wrap:balance}
h2{margin:0;font-size:15px;font-weight:600}
p{margin:0;color:var(--muted);text-wrap:pretty}
hr{margin:24px -28px 20px;border:0;border-top:1px solid var(--line)}
form{margin-top:12px}
label{display:flex;gap:12px;align-items:flex-start;padding:10px 0;cursor:pointer}
label+label{border-top:1px solid var(--line)}
input{flex:none;width:16px;height:16px;margin:3px 0 0;accent-color:var(--btn);cursor:pointer}
input:disabled{cursor:default}input:disabled+span{color:var(--muted)}
small{display:block;color:var(--muted);font-size:13px}
button{display:block;width:100%;min-height:40px;margin-top:12px;padding:0 16px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg);font:inherit;font-weight:500;cursor:pointer;transition:transform 160ms ease-out,opacity 150ms ease}
button:active{transform:scale(.98)}
.primary{background:var(--btn);border-color:var(--btn);color:var(--btn-fg)}
@media(hover:hover){button:hover{opacity:.88}}
:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
@media(max-width:420px){main{padding:20px}hr{margin:20px -20px 16px}}
@media(prefers-reduced-motion:reduce){button{transition:none}}`;

const TEXT = {
  en: {
    title: "Unsubscribe",
    ask: "Stop receiving these emails?",
    askNamed: (name: string) => `Stop receiving the “${name}” emails?`,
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
    askNamed: (name: string) => `Ne plus recevoir les emails « ${name} » ?`,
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
      `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(tx.title)}</title><style>${CSS}</style></head><body><main><h1>${esc(tx.title)}</h1><p>${esc(message)}</p>${form}</main></body></html>`,
      { status, headers: { "content-type": "text/html; charset=utf-8" } },
    );
  const invalid = () => page(400, tx.invalid);

  return {
    nudgeUnsubscribePage: createAuthEndpoint(
      "/nudge/unsubscribe",
      { method: "GET", metadata: { $Infer: { query: {} as { t?: string } } } },
      async (ctx) => {
        const t = String((ctx.query as { t?: string } | undefined)?.t ?? "");
        const token = await verifyLink(options, ctx, t);
        if (!token) return invalid();
        const redirectTo = options.unsubscribe?.redirectTo;
        if (redirectTo) {
          // Keeps any query string redirectTo already has; a relative redirectTo is resolved against appUrl.
          const location = new URL(redirectTo, (await resolveRequest(options, ctx)).appUrl);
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
        const all = `<form method="POST" action="${esc(action)}"><label><input type="checkbox" name="scope" value="all"><span>${esc(tx.all)}</span></label><button type="submit" class="primary">${esc(tx.button)}</button></form>`;
        const listed = listedSequences(options, modes);
        // Names the sequence the button unsubscribes from when its box is left unticked.
        const named = options.sequences.find((s) => s.id === token.scope);
        const ask = named ? tx.askNamed(named.label ?? named.id) : tx.ask;
        if (listed.length === 0) return page(200, ask, all);
        // A checked box is a list the person keeps; the form can only turn lists off, never on (the token may be forwarded).
        const boxes = listed
          .map((s) => {
            const on = !scopes.has(s.id);
            // `shown:` names the lists this page offered: the form never touches one it did not show.
            const shown = on ? `<input type="hidden" name="shown:${esc(s.id)}" value="1">` : "";
            return `${shown}<label><input type="checkbox" name="keep:${esc(s.id)}" value="1"${on ? " checked" : " disabled"}><span>${esc(s.label ?? s.id)}${s.description ? `<small>${esc(s.description)}</small>` : ""}${on ? "" : `<small>${esc(tx.off)}</small>`}</span></label>`;
          })
          .join("");
        const choices = `<hr><h2>${esc(tx.choose)}</h2><form method="POST" action="${esc(`unsubscribe/choices${action}`)}">${boxes}<button type="submit">${esc(tx.save)}</button></form>`;
        return page(200, ask, all + choices);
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
        const token = await verifyLink(options, ctx, t);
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

    // The page's per-sequence form: every sequence the page showed whose box is not posted checked gets turned off.
    // A sequence deployed or switched on after the page loaded was not shown, so it is left alone.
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
        const token = await verifyLink(options, ctx, t);
        if (!token) return invalid();
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        const store = createStore(ctx.context.adapter);
        if (!(await store.getUser(token.userId))) return invalid();
        const scopes = new Set((await store.listUnsubscribes(token.userId)).map((r) => r.scope));
        if (scopes.has("suppressed")) return page(200, tx.suppressed);
        // With "all" off, per-sequence rows would change nothing now and silently stay after a resubscribe.
        if (scopes.has("all")) return page(200, tx.done);
        for (const s of listedSequences(options, await store.getModes()))
          if (body[`shown:${s.id}`] !== undefined && body[`keep:${s.id}`] === undefined)
            await store.unsubscribe(token.userId, s.id, "user");
        return page(200, tx.saved);
      },
    ),
  };
}
