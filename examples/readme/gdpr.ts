import { betterAuth } from "better-auth";
import { nudge, sequence, step } from "better-nudge";
import { resend } from "better-nudge/providers";

declare const consent: { has(userId: string, purpose: string): Promise<boolean> };

export const auth = betterAuth({
  plugins: [
    nudge({
      secret: process.env.NUDGE_SECRET!,
      from: "Acme <hello@acme.com>",
      send: resend({ apiKey: process.env.RESEND_API_KEY! }),
      // Keep send rows 90 days (default 365): at least the longest step + grace + 1 day, or startup throws.
      retention: "90d",
      // A global condition. false skips the email ("not_eligible"), a throw skips it ("error").
      canReceive: async (user, { category }) => category === "transactional" || (await consent.has(user.id, "marketing")),
      sequences: [
        sequence("welcome", {
          start: { kind: "first", event: "signup" },
          steps: [step("5d", { id: "tips", template: () => ({ subject: "Tips", html: "<p>...</p>" }) })],
        }),
      ],
    }),
  ],
});

// Everything kept about one person (activity, every send, unsubscribes), for an access request.
const record = await auth.api.nudgeExportUser({ body: { userId: "u_1" } });
console.log(record.sends.length);

// Stop all emails to an address (what the bounce webhook does).
await auth.api.nudgeSuppress({ body: { email: "bounced@example.com", reason: "bounce" } });
