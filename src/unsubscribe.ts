const enc = new TextEncoder();
const dec = new TextDecoder();

const b64 = (bytes: Uint8Array): string => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const unb64 = (s: string): Uint8Array<ArrayBuffer> => {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("not base64url");
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};
const hmacKey = (secret: string, usage: "sign" | "verify") =>
  crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);

/**
 * Signs an unsubscribe token: `base64url(JSON {u, s}) + "." + base64url(HMAC-SHA256)`.
 * The payload is JSON rather than `userId.scope` because a scope may contain a dot.
 * @param secret - The HMAC secret (the plugin's `secret` option).
 * @param userId - The user the link belongs to.
 * @param scope - `"all"` or a sequence id.
 * @returns The URL-safe token.
 */
export async function signUnsubscribe(secret: string, userId: string, scope: string): Promise<string> {
  const payload = b64(enc.encode(JSON.stringify({ u: userId, s: scope })));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret, "sign"), enc.encode(payload));
  return `${payload}.${b64(new Uint8Array(sig))}`;
}

/**
 * Checks a token's signature (constant time, by `crypto.subtle.verify`) and reads it.
 * @param secret - The HMAC secret.
 * @param token - The token from the link.
 * @returns The user and scope, or null on any malformed or forged token. Never throws.
 */
export async function verifyUnsubscribe(
  secret: string,
  token: string,
): Promise<{ userId: string; scope: string } | null> {
  try {
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    const [payload, sig] = parts;
    if (!(await crypto.subtle.verify("HMAC", await hmacKey(secret, "verify"), unb64(sig), enc.encode(payload))))
      return null;
    const { u, s } = JSON.parse(dec.decode(unb64(payload)));
    return typeof u === "string" && u && typeof s === "string" && s ? { userId: u, scope: s } : null;
  } catch {
    return null;
  }
}

/**
 * The link put in emails.
 * @param appUrl - The app's public origin, without a trailing slash.
 * @param basePath - Better Auth's base path (default `/api/auth`).
 * @param token - A token from `signUnsubscribe`.
 * @returns The absolute URL of the unsubscribe page.
 */
export function unsubscribeUrl(appUrl: string, basePath: string, token: string): string {
  return `${appUrl}${basePath}/nudge/unsubscribe?t=${encodeURIComponent(token)}`;
}
