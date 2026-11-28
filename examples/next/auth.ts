import { betterAuth } from "better-auth";
import { escapeHtml, last, nudge, on, sequence, step } from "better-nudge";
import { resend } from "better-nudge/providers";

// An untyped sample: replace the copy with your own templates.
export const auth = betterAuth({
  // database, emailAndPassword, ...
  plugins: [
    nudge({
      secret: process.env.NUDGE_SECRET!, // 32 characters at least, signs the email links
      cronSecret: process.env.CRON_SECRET!, // 16 characters at least, opens /api/auth/nudge/run
      from: "Acme <hello@acme.com>",
      send: resend({ apiKey: process.env.RESEND_API_KEY! }),
      clientEvents: ["search"], // events the browser may send with authClient.nudge.track
      unsubscribe: { redirectTo: "/unsubscribe" }, // the page in app/unsubscribe/page.tsx
      sequences: [
        sequence("welcome", {
          label: "Getting started tips",
          start: on("signup"),
          steps: [
            step("5d", {
              id: "tips",
              template: ({ user, unsubscribeUrl }) => ({
                subject: "Three tips to get started",
                html: `<p>Hi ${escapeHtml(user.name ?? "")},</p><p>...</p><a href="${unsubscribeUrl}">Unsubscribe</a>`,
              }),
            }),
            step("10d", {
              id: "first-alert",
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
          label: "We miss you",
          start: last("search"),
          steps: [
            step("10d", {
              id: "miss-you",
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
