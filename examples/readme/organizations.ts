import { betterAuth } from "better-auth";
import { organization } from "better-auth/plugins";
import { last, nudge, on, sequence, step } from "better-nudge";

declare const send: Parameters<typeof nudge>[0]["send"];

export const auth = betterAuth({
  plugins: [
    organization(),
    nudge({
      from: "Acme <hello@acme.com>",
      send,
      // Who may get marketing emails: here a consent box your signup form stores on the user (docs/gdpr.md).
      canReceive: (user) => user.marketingConsent === true,
      sequences: [
        // Organization created, nobody invited after 3 days: email the owner.
        sequence("invite_team", {
          scope: "organization",
          start: on("organization.created"),
          stopWhen: on("member.invited"),
          steps: [
            step("3d", {
              id: "invite",
              template: ({ organization, appUrl, unsubscribeUrl }) => ({
                subject: `Invite your team to ${organization?.name}`,
                html: `<a href="${appUrl}/team">Invite your team</a> <a href="${unsubscribeUrl}">Unsubscribe</a>`,
              }),
            }),
          ],
        }),
        // Nothing rendered for 3 weeks: email its owners and admins.
        sequence("quiet_workspace", {
          scope: "organization",
          start: last("render"),
          recipients: ["owner", "admin"],
          steps: [
            step("3w", {
              id: "quiet",
              template: ({ organization }) => ({ subject: `${organization?.name} has been quiet`, html: "<p>...</p>" }),
            }),
          ],
        }),
      ],
    }),
  ],
});

// Where a render happens, on the server:
export const rendered = (organizationId: string) =>
  auth.api.nudgeTrack({ body: { organizationId, event: "render" } });
