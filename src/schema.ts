import type { BetterAuthPluginDBSchema } from "better-auth/db";

const userRef = {
  type: "string",
  required: true,
  references: { model: "user", field: "id", onDelete: "cascade" },
} as const;
const uniqueKey = { type: "string", required: true, unique: true } as const;

/** The four tables of the plugin (spec section 6). Names can be overridden like any Better Auth plugin. */
export const nudgeSchema = {
  nudgeActivity: {
    fields: {
      key: uniqueKey,
      userId: userRef,
      event: { type: "string", required: true },
      firstAt: { type: "date", required: true },
      lastAt: { type: "date", required: true },
      count: { type: "number", required: true },
      lastData: { type: "json", required: false },
    },
    indexes: [{ fields: ["event", "lastAt"] }, { fields: ["event", "firstAt"] }],
  },
  nudgeSend: {
    fields: {
      key: uniqueKey,
      userId: userRef,
      sequence: { type: "string", required: true },
      step: { type: "string", required: true },
      anchor: { type: "date", required: true },
      mode: { type: "string", required: true },
      category: { type: "string", required: true },
      status: { type: "string", required: true },
      retryable: { type: "boolean", required: true },
      to: { type: "string", required: true },
      subject: { type: "string", required: true },
      providerId: { type: "string", required: false },
      error: { type: "string", required: false },
      attempts: { type: "number", required: true },
      createdAt: { type: "date", required: true },
      sentAt: { type: "date", required: false },
    },
    indexes: [{ fields: ["userId", "sentAt"] }, { fields: ["createdAt"] }],
  },
  nudgeSetting: {
    fields: {
      sequence: { type: "string", required: true, unique: true },
      mode: { type: "string", required: true },
      updatedAt: { type: "date", required: true },
      updatedBy: { type: "string", required: true },
    },
  },
  nudgeUnsubscribe: {
    fields: {
      key: uniqueKey,
      userId: userRef,
      scope: { type: "string", required: true },
      /** "user", "one_click", "admin", "bounce", "complaint" or the project's own; null on 0.1 rows. */
      reason: { type: "string", required: false },
      createdAt: { type: "date", required: true },
    },
  },
} satisfies BetterAuthPluginDBSchema;
