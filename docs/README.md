# better-nudge docs

Start with the [README](../README.md): what the package does and the Quick start. These pages go further. They ship with the package, in `node_modules/better-nudge/docs/`, so they always match the version you installed.

| Page | Read it to |
|---|---|
| [Sequences](sequences.md) | Write sequences: anchors, steps, stop rules, categories, budget, modes, `candidates` and `ref`, events, templates |
| [Organizations](organizations.md) | Write sequences about a workspace, with Better Auth's organization plugin |
| [Providers](providers.md) | Send through Resend, Postmark, Cloudflare, SMTP or your own function; handle bounces |
| [Cron](cron.md) | Schedule the run on Vercel, a server, GitHub Actions or Cloudflare; read its report |
| [Admin](admin.md) | Mount the admin, who may open it, sample values, theming, the headless hooks |
| [Preferences and GDPR](gdpr.md) | Consent (`canReceive`), unsubscribe, preferences, export, retention, suppression, deletion |
| [Tables](tables.md) | The four tables, their columns and indexes, what is deleted and when |
| [Operations](operations.md) | Send window, scaling, the run lock, safety, rate limits, databases |
| [API reference](api.md) | Exports, server calls, HTTP routes, error codes, every option |
| [Benchmarks](benchmarks.md) | The engine's numbers and how they were measured |

## For coding agents

Add this line to your project's `AGENTS.md` (or `CLAUDE.md`):

```
For better-nudge, read node_modules/better-nudge/docs/ before writing code.
```

Or install the skill: `npx skills add Benoitded/better-nudge`.

The rules that matter most:

- Every step has an explicit `id` that never changes: renaming one resends it.
- An anchor from `candidates()` is stable from run to run, never `new Date()`.
- Two objects of one person (two invoices) need a `ref` each.
- Marketing steps need `canReceive`.
- Index `user.createdAt` when a sequence starts on `signup`.
- Everything starts in dry run: switch a sequence to live in the admin after reading its plan.
