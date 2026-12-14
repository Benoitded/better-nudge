// The plugin's own floor is Node 20, but vitest needs Node 22.12: this checks the built package on Node 20 without it.
// Run after `pnpm build`: node tests/smoke/node20.mjs
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { PGliteDialect } from "kysely-pglite-dialect";
import { nudge, sequence, step } from "../../dist/index.mjs";
import "../../dist/providers/index.mjs";
import "../../dist/client.mjs";

const db = new PGlite();
const sent = [];
let userId = "";
const auth = betterAuth({
  secret: "smoke-secret-smoke-secret-smoke-secret",
  baseURL: "http://localhost:3000",
  database: { dialect: new PGliteDialect(db), type: "postgres" },
  emailAndPassword: { enabled: true },
  plugins: [
    nudge({
      secret: "smoke-nudge-secret-smoke-nudge-secret",
      from: "smoke@example.com",
      canReceive: () => true,
      send: async (email) => {
        sent.push(email);
        return { id: "smoke" };
      },
      sequences: [
        sequence("smoke", {
          candidates: async () => [{ userId, anchor: new Date(Date.now() - 2 * 86_400_000) }],
          steps: [step("1d", { id: "1d", template: () => ({ subject: "Hi", text: "Hello" }) })],
          mode: "live",
        }),
      ],
    }),
  ],
});
await (await getMigrations(auth.options)).runMigrations();
userId = (await auth.api.signUpEmail({ body: { email: "smoke@example.com", password: "password-1234", name: "S" } }))
  .user.id;
// Marketing steps skip unverified addresses by default.
await (await auth.$context).internalAdapter.updateUser(userId, { emailVerified: true });
const first = await auth.api.nudgeRun();
const second = await auth.api.nudgeRun();
assert.equal(first.perSequence.smoke.sent, 1);
assert.equal(second.perSequence.smoke.skipped.already_sent, 1);
assert.equal(sent.length, 1);
assert.ok(sent[0].headers["List-Unsubscribe"]);
await db.close();
console.info(`node ${process.version}: smoke ok`);
