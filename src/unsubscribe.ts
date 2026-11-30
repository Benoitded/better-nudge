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
 * @param secrets - The HMAC secret, or every secret the token may have been signed with (tried in order).
 * @param token - The token from the link.
 * @returns The user and scope, or null on any malformed or forged token. Never throws.
 */
export async function verifyUnsubscribe(
  secrets: string | readonly string[],
  token: string,
): Promise<{ userId: string; scope: string } | null> {
  try {
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    const [payload, sig] = parts;
    let valid = false;
    for (const secret of typeof secrets === "string" ? [secrets] : secrets) {
      valid = await crypto.subtle.verify("HMAC", await hmacKey(secret, "verify"), unb64(sig), enc.encode(payload));
      if (valid) break;
    }
    if (!valid) return null;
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

const derived = new Map<string, Promise<string>>();

/**
 * The key of the links in emails: the `secret` option when set, otherwise HMAC-SHA256 of a fixed label keyed by
 * Better Auth's secret, so the auth secret itself never signs a link. Memoized per auth secret.
 * @param secret - The plugin's `secret` option (optional).
 * @param authSecret - Better Auth's secret (`ctx.context.secret`).
 * @returns The key, base64url.
 */
export function linkSecret(secret: string | undefined, authSecret: string): Promise<string> {
  if (secret) return Promise.resolve(secret);
  let key = derived.get(authSecret);
  if (!key) {
    key = hmacKey(authSecret, "sign")
      .then((k) => crypto.subtle.sign("HMAC", k, enc.encode("better-nudge:links")))
      .then((sig) => b64(new Uint8Array(sig)));
    derived.set(authSecret, key);
  }
  return key;
}

/** The part of Better Auth's context that holds its secrets (`secretConfig` is a `SecretConfig` with `secrets`). */
export interface AuthSecrets {
  secret: string;
  secretConfig?: string | { keys: Map<number, string>; legacySecret?: string | undefined } | undefined;
}

/**
 * Every key a link in an email may have been signed with: the `secret` option alone when set, otherwise the key
 * derived from Better Auth's current secret first, then from each version of `secrets` and the legacy
 * `BETTER_AUTH_SECRET`, so a link survives a versioned rotation for as long as its secret stays configured.
 * @param secret - The plugin's `secret` option (optional).
 * @param auth - Better Auth's context (`ctx.context`).
 * @returns The keys, base64url, the signing key first.
 */
export function linkSecrets(secret: string | undefined, auth: AuthSecrets): Promise<string[]> {
  if (secret) return Promise.resolve([secret]);
  const sources = new Set([auth.secret]);
  const config = auth.secretConfig;
  if (config && typeof config === "object") {
    for (const value of config.keys.values()) sources.add(value);
    if (config.legacySecret) sources.add(config.legacySecret);
  }
  return Promise.all([...sources].map((s) => linkSecret(undefined, s)));
}
