import type { NudgeOptions } from "better-nudge";

// Another guard than the default (`admin` among the comma-separated roles of `user.role`).
export const admin = {
  isAdmin: (user) => user.role === "owner",
} satisfies Partial<NudgeOptions>;

// Rename the plugin's tables or columns.
export const renamed = {
  schema: { nudgeSend: { modelName: "nudge_sends" } },
} satisfies Partial<NudgeOptions>;

// Your own unsubscribe page (the token arrives as ?t=). Without it the built-in page is used.
export const ownPage = {
  unsubscribe: { redirectTo: "/unsubscribe", locale: "fr" },
} satisfies Partial<NudgeOptions>;
