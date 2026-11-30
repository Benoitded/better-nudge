// CommonJS consumers (a tsx or Jest setup, a CJS script) load the package through require(), which loads ES modules
// on Node 20.19+ and 22.12+. Run after `pnpm build`: node tests/smoke/require.cjs
const assert = require("node:assert/strict");

assert.equal(typeof require("better-nudge").nudge, "function");
assert.equal(typeof require("better-nudge/client").nudgeClient, "function");
assert.equal(typeof require("better-nudge/providers").resend, "function");
console.log("require() resolves better-nudge, better-nudge/client and better-nudge/providers");
