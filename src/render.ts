import type { EmailContent, NudgeOptions, StepDef, TemplateContext } from "./types";

/** The rejection of withTimeout, so the run can tell a timeout (never retried) from a provider error. */
export class TimeoutError extends Error {}

/**
 * Renders a step's template. A `react` node without html goes through the `render` option (the text is not derived: pass
 * `text` yourself).
 * @param step - The step.
 * @param ctx - The template context.
 * @param render - The `render` option.
 * @returns The subject, at least one of html and text, and the optional replyTo and tags.
 * @throws Error "pass a render option to use react templates" or "template returned no body".
 */
export async function renderTemplate(
  step: StepDef,
  ctx: TemplateContext,
  render?: NudgeOptions["render"],
): Promise<EmailContent & { subject: string }> {
  const { react, ...email } = await step.template(ctx);
  if (react != null && !email.html) {
    if (!render) throw new Error("pass a render option to use react templates");
    email.html = await render(react);
  }
  if (!email.html && !email.text) throw new Error("template returned no body");
  return email;
}

/**
 * Rejects with a TimeoutError when `p` has not settled after `ms`, aborting `controller` first; the timer is cleared
 * either way.
 * @param p - The promise.
 * @param ms - The delay in milliseconds.
 * @param message - The error message.
 * @param controller - Aborted on expiry (optional).
 * @returns The promise's value.
 */
export function withTimeout<T>(p: Promise<T>, ms: number, message: string, controller?: AbortController): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // Reject before aborting: a callback that rejects synchronously on abort must not win the race.
      reject(new TimeoutError(message));
      controller?.abort();
    }, ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Escapes text for HTML (element content and quoted attributes). Use it for anything user-provided in a template.
 * @param s - The text.
 * @returns The escaped text.
 */
export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
