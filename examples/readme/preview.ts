import { step, type Template } from "better-nudge";

declare const missYou: Template;

export const missYouStep = step("10d", {
  id: "miss-you",
  template: missYou,
  // The playground offers one field per string of `data`; list every field the template reads.
  preview: {
    name: "Sam",
    locale: "fr",
    // Your own user fields (Better Auth's additionalFields), read as ctx.user.prenom.
    user: { prenom: "Camille" },
    data: { city: "Lyon", trialEnds: "2026-12-01" },
    // Optional: a field's label in the playground (default: its key in words, "Trial ends").
    labels: { city: "City of the search", prenom: "First name" },
    organization: { name: "Rivera Lab" },
  },
});
