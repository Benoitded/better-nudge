import { relations } from "drizzle-orm";
import {
  pgTable,
  text,
  timestamp,
  boolean,
  integer,
  jsonb,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  image: text("image"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull(),
  role: text("role"),
  banned: boolean("banned"),
});

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    activeOrganizationId: text("active_organization_id"),
  },
  (table) => [index("session_userId_idx").on(table.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at"),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index("account_userId_idx").on(table.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

export const nudgeActivity = pgTable(
  "nudge_activity",
  {
    id: text("id").primaryKey(),
    key: text("key").notNull(),
    userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),
    organizationId: text("organization_id"),
    event: text("event").notNull(),
    firstAt: timestamp("first_at").notNull(),
    lastAt: timestamp("last_at").notNull(),
    count: integer("count").notNull(),
    lastData: jsonb("last_data"),
  },
  (table) => [
    uniqueIndex("nudgeActivity_key_uidx").on(table.key),
    index("nudgeActivity_event_lastAt_idx").on(table.event, table.lastAt),
    index("nudgeActivity_event_firstAt_idx").on(table.event, table.firstAt),
    index("nudgeActivity_organizationId_idx").on(table.organizationId),
    index("nudgeActivity_userId_idx").on(table.userId),
  ],
);

export const nudgeSend = pgTable(
  "nudge_send",
  {
    id: text("id").primaryKey(),
    key: text("key").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    organizationId: text("organization_id"),
    ref: text("ref"),
    sequence: text("sequence").notNull(),
    step: text("step").notNull(),
    anchor: timestamp("anchor").notNull(),
    mode: text("mode").notNull(),
    category: text("category").notNull(),
    status: text("status").notNull(),
    retryable: boolean("retryable").notNull(),
    to: text("to").notNull(),
    subject: text("subject").notNull(),
    providerId: text("provider_id"),
    error: text("error"),
    attempts: integer("attempts").notNull(),
    createdAt: timestamp("created_at").notNull(),
    sentAt: timestamp("sent_at"),
  },
  (table) => [
    uniqueIndex("nudgeSend_key_uidx").on(table.key),
    index("nudgeSend_userId_sentAt_idx").on(table.userId, table.sentAt),
    index("nudgeSend_createdAt_idx").on(table.createdAt),
    index("nudgeSend_sequence_createdAt_idx").on(
      table.sequence,
      table.createdAt,
    ),
    index("nudgeSend_status_createdAt_idx").on(table.status, table.createdAt),
  ],
);

export const nudgeSetting = pgTable(
  "nudge_setting",
  {
    id: text("id").primaryKey(),
    sequence: text("sequence").notNull(),
    mode: text("mode").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
    updatedBy: text("updated_by").notNull(),
  },
  (table) => [uniqueIndex("nudgeSetting_sequence_uidx").on(table.sequence)],
);

export const nudgeUnsubscribe = pgTable(
  "nudge_unsubscribe",
  {
    id: text("id").primaryKey(),
    key: text("key").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    scope: text("scope").notNull(),
    reason: text("reason"),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("nudgeUnsubscribe_key_uidx").on(table.key),
    index("nudgeUnsubscribe_userId_idx").on(table.userId),
  ],
);

export const organization = pgTable("organization", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  logo: text("logo"),
  createdAt: timestamp("created_at").notNull(),
  metadata: text("metadata"),
});

export const member = pgTable(
  "member",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").default("member").notNull(),
    createdAt: timestamp("created_at").notNull(),
  },
  (table) => [
    index("member_organizationId_idx").on(table.organizationId),
    index("member_userId_idx").on(table.userId),
  ],
);

export const invitation = pgTable(
  "invitation",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role"),
    status: text("status").default("pending").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    inviterId: text("inviter_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("invitation_organizationId_idx").on(table.organizationId),
    index("invitation_email_idx").on(table.email),
  ],
);

export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account),
  nudgeActivitys: many(nudgeActivity),
  nudgeSends: many(nudgeSend),
  nudgeUnsubscribes: many(nudgeUnsubscribe),
  members: many(member),
  invitations: many(invitation),
}));

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, {
    fields: [session.userId],
    references: [user.id],
  }),
}));

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, {
    fields: [account.userId],
    references: [user.id],
  }),
}));

export const nudgeActivityRelations = relations(nudgeActivity, ({ one }) => ({
  user: one(user, {
    fields: [nudgeActivity.userId],
    references: [user.id],
  }),
}));

export const nudgeSendRelations = relations(nudgeSend, ({ one }) => ({
  user: one(user, {
    fields: [nudgeSend.userId],
    references: [user.id],
  }),
}));

export const nudgeUnsubscribeRelations = relations(
  nudgeUnsubscribe,
  ({ one }) => ({
    user: one(user, {
      fields: [nudgeUnsubscribe.userId],
      references: [user.id],
    }),
  }),
);

export const organizationRelations = relations(organization, ({ many }) => ({
  members: many(member),
  invitations: many(invitation),
}));

export const memberRelations = relations(member, ({ one }) => ({
  organization: one(organization, {
    fields: [member.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [member.userId],
    references: [user.id],
  }),
}));

export const invitationRelations = relations(invitation, ({ one }) => ({
  organization: one(organization, {
    fields: [invitation.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [invitation.inviterId],
    references: [user.id],
  }),
}));
