import { betterAuth } from "better-auth";
import { escapeHtml, last, nudge, on, sequence, step } from "better-nudge";
import { Resend } from "resend";

// An untyped sample: replace the copy with your own templates.
const resend = new Resend(process.env.RESEND_API_KEY);

export const auth = betterAuth({
  // database, emailAndPassword, ...
  plugins: [
    nudge({
      secret: process.env.NUDGE_SECRET!, // 32 characters at least
      from: "Acme <hello@acme.com>",
      send: async ({ idempotencyKey, ...email }) => {
        const { data, error } = await resend.emails.send(email, { idempotencyKey });
        if (error) throw new Error(error.message);
        return { id: data?.id };
      },
      sequences: [
        sequence("welcome", {
          start: on("signup"),
          steps: [
            step("5d", {
              id: "5d",
              template: ({ user, unsubscribeUrl }) => ({
                subject: "Three tips to get started",
                html: `<p>Hi ${escapeHtml(user.name ?? "")},</p><p>...</p><a href="${unsubscribeUrl}">Unsubscribe</a>`,
              }),
            }),
            step("10d", {
              id: "10d",
              template: ({ unsubscribeUrl }) => ({
                subject: "Create your first alert",
                html: `<p>...</p><a href="${unsubscribeUrl}">Unsubscribe</a>`,
              }),
            }),
          ],
          stopWhen: on("first_search"),
          // Without this, sequences reach unverified addresses too.
          stillEligible: ({ user }) => user.emailVerified === true,
        }),
        sequence("search_paused", {
          start: last("search"),
          steps: [
            step("10d", {
              id: "10d",
              template: ({ unsubscribeUrl }) => ({
                subject: "We miss you",
                html: `<p>...</p><a href="${unsubscribeUrl}">Unsubscribe</a>`,
              }),
            }),
          ],
        }),
      ],
    }),
  ],
});
