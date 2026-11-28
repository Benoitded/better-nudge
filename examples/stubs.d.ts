// Minimal stubs so the examples type-check without installing resend or a CSS loader.
declare module "better-nudge/react/styles.css";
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
