# Organizations

With Better Auth's [organization plugin](https://www.better-auth.com/docs/plugins/organization), a sequence can be about a workspace instead of a person: `scope: "organization"`. Each organization is a candidate, and its email goes to each of its recipients ([`examples/readme/organizations.ts`](https://github.com/Benoitded/better-nudge/blob/main/examples/readme/organizations.ts)):

```ts
import { organization } from "better-auth/plugins";
import { last, nudge, on, sequence, step } from "better-nudge";

betterAuth({
  plugins: [
    organization(),
    nudge({
      // from, send, canReceive, ...
      sequences: [
        // Organization created, nobody invited after 3 days: email the owner.
        sequence("invite_team", {
          scope: "organization",
          start: on("organization.created"),
          stopWhen: on("member.invited"),
          steps: [step("3d", { id: "invite", template: inviteTeam })],
        }),
        // Nothing rendered for 3 weeks: email its owners and admins.
        sequence("quiet_workspace", {
          scope: "organization",
          start: last("render"),
          recipients: ["owner", "admin"],
          steps: [step("3w", { id: "quiet", template: quiet })],
        }),
      ],
    }),
  ],
});
// Where a render happens: auth.api.nudgeTrack({ body: { organizationId, event: "render" } })
```

- **Recipients**: member roles, default `["owner"]`; a member matches when one of its comma-separated roles (`"member,admin"`) is listed. Or a function `(organization, members) => userId[]`.
- **Anchors and stops read the organization's activity**: `on("organization.created")` reads `organization.createdAt` (index it on a large table), and `on`/`last` of any other event read what was recorded for the organization with `nudgeTrack({ body: { organizationId, event } })`. The browser may record an organization event too (`authClient.nudge.track({ event, organizationId })`), when it is in `clientEvents` and the signed-in user is a member of that organization (403 `NOT_A_MEMBER` otherwise).
- **Recorded for you**: `member.invited` (an invitation is created), `member.added` (an invitation is accepted, or `addMember`), `member.removed` (`removeMember` or a member leaves), through the organization plugin's own routes. Deleting an organization through its route deletes its activity. These names and `organization.created` belong to organization sequences; `signup`, `login` and `email_verified` to person sequences, and startup throws on a mix.
- **Everything else is per recipient**: unsubscribes (that sequence or all), suppression, verified addresses, `canReceive`, the daily budget, the send window in the recipient's time zone. One person who owns two organizations gets one email for each (the dedupe key holds the organization), within their daily budget.
- **Right before sending**, the organization and its members are read again: an organization deleted, or a recipient who left it or lost the role, is skipped `no_recipient`.
- **Templates** get `organization` (`id`, `name`, `slug` and the rest of its row) next to the recipient `user`; stop functions and `stillEligible` get it too. Treat `data` of an organization event as member-written: any member may record it from the browser, and it lands in the emails to owners and admins, so escape it (`escapeHtml`) like the organization's name. The admin previews an organization sequence with a sample organization.
- **`candidates`** works the same, with rows `{ organizationId, ref?, anchor, data? }`.
- The admin shows the organization's name under the recipient in the plan and the sent list, and next to each send in the People tab. There is no lookup by organization: look up a recipient.
- `nudgeBackfill` is per person only, and `nudgeTrack` records the time of the call, not the time of the event: an organization's history before the install cannot be backdated. Start organization sequences on events recorded from the install on, or use `candidates` with your own dates.
- Without the organization plugin, organization sequences turn the plugin off (503 `NUDGE_DISABLED` on runs and links, one error at startup); person sequences need nothing from it.
