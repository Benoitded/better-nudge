# Security

## Reporting a vulnerability

Please do not open a public issue. Use GitHub's private reporting instead: **Security > Report a vulnerability** on [the repository](https://github.com/Benoitded/better-nudge/security/advisories/new).

Things that matter most here:

- a way to send an email twice, or to someone who unsubscribed or was suppressed;
- a way to forge or reuse an unsubscribe token beyond what the README describes (a token can only unsubscribe, never resubscribe);
- a way to reach `/nudge/run`, `/nudge/admin/*`, `nudgeExportUser` or `nudgeSuppress` without the right secret, session or role;
- a way to read another person's preferences or data.

## Supported versions

Only the latest published version receives fixes while the package is in 0.x.
