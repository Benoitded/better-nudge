import { render } from "@react-email/render";
import { escapeHtml, nudge, type Template } from "better-nudge";
import { resend } from "better-nudge/providers";

// html and text: escape anything the user typed
export const tips: Template = ({ user, unsubscribeUrl, appUrl }) => ({
  subject: `${user.name ?? "Hi"}, three tips to get started`,
  html: `<p>Hi ${escapeHtml(user.name ?? "")},</p><a href="${appUrl}">Open the app</a><a href="${unsubscribeUrl}">Unsubscribe</a>`,
  text: `Open the app: ${appUrl}\nUnsubscribe: ${unsubscribeUrl}`,
});

// react: give nudge() a `render`, and the plain text yourself
declare const Welcome: (props: { name: string }) => unknown;
export const welcome: Template = async ({ user }) => {
  const node = Welcome({ name: user.name ?? "" });
  return { subject: "Welcome", react: node, text: await render(node, { plainText: true }) };
};

export const options = {
  secret: "x".repeat(32),
  from: "Acme <hello@acme.com>",
  send: resend({ apiKey: "re_..." }),
  render: (node: unknown) => render(node),
  sequences: [],
} satisfies Parameters<typeof nudge>[0];
