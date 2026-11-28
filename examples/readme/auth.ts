import { betterAuth } from "better-auth";
import { escapeHtml, last, nudge, on, sequence, step, type Template } from "better-nudge";
import { resend } from "better-nudge/providers";

const tips: Template = ({ user, unsubscribeUrl }) => ({
  subject: `${user.name ?? "Hi"}, three tips to get started`,
  html: `<p>Hi ${escapeHtml(user.name ?? "")},</p><p>...</p><a href="${unsubscribeUrl}">Unsubscribe</a>`,
  text: `Hi, ...\n\nUnsubscribe: ${unsubscribeUrl}`,
});
const createAlert: Template = ({ unsubscribeUrl }) => ({
  subject: "Create your first alert",
  html: `<p>...</p><a href="${unsubscribeUrl}">Unsubscribe</a>`,
});
const weMissYou: Template = ({ unsubscribeUrl }) => ({
  subject: "We miss you",
  html: `<p>...</p><a href="${unsubscribeUrl}">Unsubscribe</a>`,
});

export const auth = betterAuth({
  // database, emailAndPassword, ...
  plugins: [
    nudge({
      secret: process.env.NUDGE_SECRET!, // 32 characters at least
      cronSecret: process.env.CRON_SECRET!, // 16 characters at least
      from: "Acme <hello@acme.com>",
      send: resend({ apiKey: process.env.RESEND_API_KEY! }),
      // The events the browser may record with authClient.nudge.track (default: none).
      clientEvents: ["search", "first_search"],
      sequences: [
        sequence("welcome", {
          start: on("signup"),
          steps: [
            step("5d", { id: "tips", template: tips }),
            step("10d", { id: "first-alert", template: createAlert }),
          ],
          stopWhen: on("first_search"),
          // Sequences reach unverified addresses unless you say otherwise.
          stillEligible: ({ user }) => user.emailVerified === true,
        }),
        sequence("search_paused", {
          start: last("search"),
          steps: [step("10d", { id: "miss-you", template: weMissYou })],
        }),
      ],
    }),
  ],
});
