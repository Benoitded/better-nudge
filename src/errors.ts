// Each code with its HTTP status and default sentence. A code is stable; its sentence may say more (which field).
const ERRORS = {
  INVALID_INPUT: ["BAD_REQUEST", "invalid input"],
  DATA_TOO_LARGE: ["BAD_REQUEST", "data too large (max 4 KB)"],
  UNKNOWN_SCOPE: ["BAD_REQUEST", "unknown scope"],
  UNAUTHORIZED: ["UNAUTHORIZED", "unauthorized"],
  CRON_DISABLED: ["UNAUTHORIZED", "cron route disabled: set cronSecret"],
  INVALID_LINK: ["UNAUTHORIZED", "invalid link"],
  FORBIDDEN: ["FORBIDDEN", "forbidden"],
  EVENT_NOT_ALLOWED: ["FORBIDDEN", "event not allowed from the client"],
  NOT_A_MEMBER: ["FORBIDDEN", "not a member of this organization"],
  ADDRESS_SUPPRESSED: ["FORBIDDEN", "this address is suppressed"],
  SIGN_IN_TO_RESUBSCRIBE: ["FORBIDDEN", "sign in to resubscribe"],
  UNKNOWN_SEQUENCE: ["NOT_FOUND", "unknown sequence"],
  UNKNOWN_STEP: ["NOT_FOUND", "unknown sequence or step"],
  USER_NOT_FOUND: ["NOT_FOUND", "user not found"],
  TEMPLATE_FAILED: ["UNPROCESSABLE_ENTITY", "the template failed"],
  SEND_FAILED: ["BAD_GATEWAY", "the test send failed"],
  NUDGE_DISABLED: ["SERVICE_UNAVAILABLE", "better-nudge is disabled by a configuration problem"],
} as const;

/** A stable code of an endpoint error, answered as `code` next to `error`. */
export type NudgeErrorCode = keyof typeof ERRORS;

/** @internal The HTTP status name of a code. */
export const errorStatus = (code: NudgeErrorCode) => ERRORS[code][0];

/**
 * The plugin's error codes, Better Auth style (`{ code, message }` by code): `$ERROR_CODES` on the server and the
 * client plugin.
 */
export const NUDGE_ERROR_CODES = Object.fromEntries(
  Object.entries(ERRORS).map(([code, [, message]]) => [code, { code, message }]),
) as { [K in NudgeErrorCode]: { readonly code: K; message: string } };
