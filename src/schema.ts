import type { BetterAuthPluginDBSchema } from "better-auth/db";

const userRef = {
  type: "string",
  required: true,
  references: { model: "user", field: "id", onDelete: "cascade" },
} as const;
const key = { type: "string", required: true } as const;
// Unique keys are table-level indexes, not field-level `unique: true`: every adapter creates those, MongoDB's included.
const uniqueKey = { fields: ["key"], unique: true } as const;

/** The four tables of the plugin (spec section 6). Names can be overridden like any Better Auth plugin. */
export const nudgeSchema = {
  nudgeActivity: {
    fields: {
      key,
      // A row belongs to a user or, with Better Auth's organization plugin, to an organization (no foreign key: the
      // organization table may not exist; the plugin deletes these rows when the organization is deleted).
      userId: { ...userRef, required: false },
      organizationId: { type: "string", required: false },
      event: { type: "string", required: true },
      firstAt: { type: "date", required: true },
      lastAt: { type: "date", required: true },
      count: { type: "number", required: true },
      lastData: { type: "json", required: false },
    },
    indexes: [
      uniqueKey,
      { fields: ["event", "lastAt"] },
      { fields: ["event", "firstAt"] },
      // The organization delete hook and organization sequences read activity by organization.
      { fields: ["organizationId"] },
      // A person's activity: the export, the admin's People tab and the account deletion cascade.
      { fields: ["userId"] },
    ],
  },
  nudgeSend: {
    fields: {
      key,
      userId: userRef,
      /** Set for an organization sequence: the organization the email was about. */
      organizationId: { type: "string", required: false },
      /** The object the email was about, when candidates() gave a ref. */
      ref: { type: "string", required: false },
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
    indexes: [
      uniqueKey,
      { fields: ["userId", "sentAt"] },
      { fields: ["createdAt"] },
      // The admin: a sequence's last 30 days, and the Sent tab's counts by status.
      { fields: ["sequence", "createdAt"] },
      { fields: ["status", "createdAt"] },
    ],
  },
  nudgeSetting: {
    fields: {
      sequence: { type: "string", required: true },
      mode: { type: "string", required: true },
      updatedAt: { type: "date", required: true },
      updatedBy: { type: "string", required: true },
    },
    indexes: [{ fields: ["sequence"], unique: true }],
  },
  nudgeUnsubscribe: {
    fields: {
      key,
      userId: userRef,
      scope: { type: "string", required: true },
      /** "user", "one_click", "admin", "bounce", "complaint" or the project's own; null when none was given. */
      reason: { type: "string", required: false },
      createdAt: { type: "date", required: true },
    },
    // Each chunk of a run reads the unsubscribes of its people by userId.
    indexes: [uniqueKey, { fields: ["userId"] }],
  },
} satisfies BetterAuthPluginDBSchema;
