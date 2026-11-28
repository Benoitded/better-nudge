// Minimal stubs so the examples type-check without installing these packages or a CSS loader.
declare module "better-nudge/react/styles.css";
declare module "@react-email/render" {
  export function render(node: unknown, options?: { plainText?: boolean }): Promise<string>;
}
declare module "nodemailer" {
  export function createTransport(options: Record<string, unknown>): {
    sendMail(msg: Record<string, unknown>): Promise<{ messageId?: string }>;
  };
}
declare module "resend" {
  export class Resend {
    constructor(apiKey?: string);
    emails: {
      send(
        email: Record<string, unknown>,
        options?: { idempotencyKey?: string },
      ): Promise<{ data: { id: string } | null; error: { message: string } | null }>;
    };
  }
}
