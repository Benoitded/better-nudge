# src/react

`better-nudge/react`: the admin (`NudgeAdmin` and its tabs), `NudgePreferences`, the headless hooks and `styles.css`. It runs inside the host app, so it must fit any app's theme, language and markup. Read the root `AGENTS.md` first.

| File                 | What                                                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `hooks.ts`           | The headless layer: `useNudgeSequences`, `useNudgePlan`, `useNudgeSends`, `useNudgePerson`, `useNudgeEmailPreview`, `useNudgePreferences`. No markup, no CSS |
| `shared.tsx`         | `useCx`, `useQuery`, `unwrap` and `NudgeClientError`, `labelsFor`, `fill` and `Fill`, `schemeAttr`, the small shared pieces                                  |
| `NudgeAdmin.tsx`     | The tab bar; each tab (`SequencesTab`, `EmailsTab`, `PlanTab`, `SendsTab`, `PeopleTab`) is also exported on its own                                          |
| `PreviewFrame.tsx`   | The email preview, in a sandboxed iframe (`allow-same-origin` only: no scripts)                                                                              |
| `labels.ts`, `fr.ts` | Every visible string: `defaultLabels` (English) and `frLabels`                                                                                               |
| `styles.css`         | The only stylesheet, shipped as `better-nudge/react/styles.css`                                                                                              |
| `index.ts`           | The public exports, under `"use client"`                                                                                                                     |

## Rules

- **Components are built on the hooks.** A new behaviour goes into `hooks.ts` first, then the component uses it. A project that brings its own UI must be able to do everything the components do.
- **Every class goes through `useCx()`**: `const cx = useCx(); <div className={cx("nudge-row")}>`. Under `unstyled` it returns no class at all. A literal `className="..."` breaks `unstyled`. Classes are prefixed `nudge-`.
- **No visible English outside `labels.ts`.** A new string gets a key in `defaultLabels`, its French twin in `frLabels` (vous, correct French typography: `labelValueSeparator` is a narrow no-break space then a colon), and is read through `labelsFor(locale, labels)`. Values go in with `fill` / `<Fill>`: `{name}` placeholders and `"one|other"` plurals picked by `{n}`. Never build a sentence by concatenation.
- **Errors**: actions reject with a `NudgeClientError` (message, code, status) through `unwrap`; show `errorMessage(err)`.
- **Theme**: colours are `--nudge-*` custom properties at the top of `styles.css`. The order of precedence, closest first: the component's `colorScheme` prop (`data-nudge-scheme`, via `schemeAttr`), then the host's `data-theme` or `.dark` / `.light` on an ancestor, then the OS (`prefers-color-scheme`). A new colour gets a light value and a dark value in all three places.
- **Touch targets**: a control is at least 44 px to the finger (`.nudge-btn::after` widens small buttons). Below 640 px (container query) lists stack each row as label and value instead of scrolling sideways.
- **Accessibility**: real buttons and inputs, labels on every control, the tab bar keyboard-navigable as it is now. Confirmations stay inline, never `window.confirm`.
- **No dependency** beyond the `react` peer: no UI kit, no icon package, no CSS framework.

## After a visual change

Run `pnpm screenshots` (Playwright, fake data on PGlite) and commit the new images in `docs/images/`: the README shows them. Then check `tests/react.test.tsx` (it renders the components with a fake client).
