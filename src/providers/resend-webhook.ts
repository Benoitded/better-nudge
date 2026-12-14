const enc = new TextEncoder();
const refuse = (error: string, status: number) => Response.json({ error }, { status });

/** Constant-time comparison of two equal-purpose strings. */
function same(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

async function sign(secret: string, content: string): Promise<string> {
  const raw = Uint8Array.from(atob(secret.replace(/^whsec_/, "")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(content)));
  return btoa(String.fromCharCode(...sig));
}

/**
 * Receives Resend webhooks (Svix-signed) and suppresses an address on a permanent bounce or a complaint.
 * https://resend.com/docs/webhooks/emails/bounced
 */
export function resendWebhook(
  auth: { api: { nudgeSuppress: (a: { body: { email: string; reason: string } }) => Promise<unknown> } },
  opts: { secret: string },
): (request: Request) => Promise<Response> {
  return async (request) => {
    const id = request.headers.get("svix-id");
    const ts = request.headers.get("svix-timestamp");
    const sigs = request.headers.get("svix-signature");
    if (!id || !ts || !sigs) return refuse("missing signature", 401);
    if (!(Math.abs(Date.now() / 1000 - Number(ts)) <= 300)) return refuse("stale timestamp", 401);
    const body = await request.text();
    const expected = await sign(opts.secret, `${id}.${ts}.${body}`);
    const ok = sigs.split(" ").some((s) => s.startsWith("v1,") && same(s.slice(3), expected));
    if (!ok) return refuse("bad signature", 401);

    // biome-ignore lint/suspicious/noExplicitAny: the webhook body is read field by field with optional chaining
    let event: any;
    try {
      event = JSON.parse(body);
    } catch {
      return refuse("invalid body", 400);
    }
    const reason =
      event?.type === "email.complained"
        ? "complaint"
        : event?.type === "email.bounced" && event.data?.bounce?.type === "Permanent"
          ? "bounce"
          : null;
    if (reason) {
      const to: unknown = event.data?.to;
      for (const email of Array.isArray(to) ? to : [to]) {
        if (typeof email === "string" && email !== "") await auth.api.nudgeSuppress({ body: { email, reason } });
      }
    }
    return Response.json({ ok: true });
  };
}
