"use client";

export type { MarkedEmail, MarkPart } from "../marks";
export { frLabels } from "./fr";
export {
  emailsOf,
  type NudgeEmailEntry,
  type NudgeSendsFilters,
  useNudgeEmailPreview,
  useNudgeEmails,
  useNudgePerson,
  useNudgePlan,
  useNudgePreferences,
  useNudgeSends,
  useNudgeSequences,
} from "./hooks";
export { defaultLabels, type Labels } from "./labels";
export {
  NudgeAdmin,
  type NudgeAdminProps,
  NudgeEmailPreview,
  type NudgeEmailPreviewProps,
  NudgeEmails,
  NudgePerson,
  NudgePlan,
  NudgeSends,
  NudgeSequences,
  type NudgeTab,
  type NudgeViewProps,
} from "./NudgeAdmin";
export { NudgePreferences, type NudgePreferencesProps } from "./NudgePreferences";
export {
  type DayInfo,
  type EmailInfo,
  type NudgeAdminClient,
  NudgeClientError,
  type NudgePreferencesClient,
  type NudgeQuery,
  type PreferencesInfo,
  type RuleInfo,
  type SendInfo,
  type SequenceInfo,
  type SequencesInfo,
  type StatusCounts,
  type StepInfo,
  type StepRef,
  type UserInfo,
} from "./shared";
