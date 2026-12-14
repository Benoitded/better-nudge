import { betterAuth } from "better-auth";
import { nudge, on, sequence, step } from "better-nudge";
import { cloudflare } from "better-nudge/providers";

interface Env {
  EMAIL: { send(msg: unknown): Promise<{ messageId: string }> }; // the send_email binding
  NUDGE_SECRET: string;
  CRON_SECRET: string;
  BASE_URL: string;
}

// A Worker gets its bindings per request: build the auth object from `env`.
const createAuth = (env: Env) =>
  betterAuth({
    baseURL: env.BASE_URL, // must be https: the List-Unsubscribe header cannot be http on Cloudflare
    // database: ...
    plugins: [
      nudge({
        secret: env.NUDGE_SECRET,
        cronSecret: env.CRON_SECRET,
        from: "Acme <hello@acme.com>",
        send: cloudflare({ binding: env.EMAIL }),
        // Who may get marketing emails: here a consent box your signup form stores on the user (docs/gdpr.md).
        canReceive: (user) => user.marketingConsent === true,
        sequences: [
          sequence("welcome", {
            start: on("signup"),
            steps: [
              step("2d", {
                id: "tips",
                template: ({ unsubscribeUrl }) => ({
                  subject: "Three tips to get started",
                  html: `<p>...</p><a href="${unsubscribeUrl}">Unsubscribe</a>`,
                }),
              }),
            ],
          }),
        ],
      }),
    ],
  });

export default {
  fetch: (request: Request, env: Env) => createAuth(env).handler(request),
  // wrangler.toml: [triggers] crons = ["*/10 * * * *"]. No HTTP call, so no bearer header.
  scheduled: async (_controller: unknown, env: Env) => {
    await createAuth(env).api.nudgeRun();
  },
};
