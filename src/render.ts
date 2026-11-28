import type { StepDef, TemplateContext } from "./types";

/** The rejection of withTimeout, so the run can tell a timeout (never retried) from a provider error. */
export class TimeoutError extends Error {}

/**
 * Renders a step's template. A `react` element without html goes through `@react-email/render`, loaded only then.
 * @param step - The step.
 * @param ctx - The template context.
 * @returns The subject and at least one of html and text.
 * @throws Error "install @react-email/render to use react templates" or "template returned no body".
 */
export async function renderTemplate(
  step: StepDef,
  ctx: TemplateContext,
): Promise<{ subject: string; html?: string; text?: string }> {
  let { subject, html, text, react } = await step.template(ctx);
  if (react != null && !html) {
    let render: typeof import("@react-email/render").render;
    try {
      ({ render } = await import("@react-email/render"));
    } catch {
      throw new Error("install @react-email/render to use react templates");
    }
    html = await render(react as never);
    text ||= await render(react as never, { plainText: true });
  }
  if (!html && !text) throw new Error("template returned no body");
  return { subject, html, text };
}

/**
 * Rejects with a TimeoutError when `p` has not settled after `ms`; the timer is cleared either way.
 * @param p - The promise.
 * @param ms - The delay in milliseconds.
 * @param message - The error message.
 * @returns The promise's value.
 */
export function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(message)), ms);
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
