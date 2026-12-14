import type { NudgeOptions } from "better-nudge";

// Another guard than the default (the admin plugin's adminRoles, default `admin`, among the roles of `user.role`).
export const admin = {
  isAdmin: (user) => user.role === "owner",
} satisfies Partial<NudgeOptions>;

// Rename the plugin's tables or columns.
export const renamed = {
  schema: { nudgeSend: { modelName: "nudge_sends" } },
} satisfies Partial<NudgeOptions>;

// Its own link key, so rotating BETTER_AUTH_SECRET keeps the links already sent working (32+ characters).
export const linkKey = {
  secret: process.env.NUDGE_SECRET,
} satisfies Partial<NudgeOptions>;

// Marketing steps to unverified addresses too (default: skipped "unverified"; transactional steps always go).
export const unverified = {
  sendToUnverified: true,
} satisfies Partial<NudgeOptions>;

// Your own unsubscribe page (the token arrives as ?t=). Without it the built-in page is used.
export const ownPage = {
  unsubscribe: { redirectTo: "/unsubscribe", locale: "fr" },
} satisfies Partial<NudgeOptions>;

// The inline images of templates (<img src="cid:logo">) in the admin preview; never applied to a send.
export const previewImages = {
  previewAssets: { logo: "https://example.com/logo.png" },
} satisfies Partial<NudgeOptions>;
