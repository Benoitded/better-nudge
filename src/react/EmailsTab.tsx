import { type CSSProperties, type FormEvent, useEffect, useRef, useState } from "react";
import type { MarkPart } from "../marks";
import { emailsOf, type NudgeEmailEntry, useNudgeEmailPreview, useNudgePerson } from "./hooks";
import type { Labels } from "./labels";
import { contentHeight } from "./PreviewFrame";
import { sequenceRules } from "./SequencesTab";
import {
  delayLabel,
  durationText,
  errorMessage,
  fill,
  Loaded,
  type SequenceInfo,
  type StepRef,
  type TabProps,
  useAdminData,
  useCx,
} from "./shared";

const DEBOUNCE_MS = 300;
// The marks are spans the plugin added: in Variables mode each shows its path instead of its value.
const MARK = /(<span data-nudge-var="([^"]*)">)[^<]*(<\/span>)/g;

/**
 * The look of the marks inside the email frame, read from the admin's CSS variables (`--nudge-mark`, `--nudge-fg`,
 * `--nudge-var-fg`, `--nudge-var-bg`, `--nudge-mono`). Each mark sets its text colour with its background, so it reads
 * in a dark scheme too, whatever the email's own colours.
 */
export interface MarkPalette {
  mark: string;
  fg: string;
  varFg: string;
  varBg: string;
  /** The font of the variable names (optional: the system monospace). */
  mono?: string;
}
const MONO = "ui-monospace,SFMono-Regular,Menlo,monospace";
/** The light defaults of styles.css, for a page that did not import it. */
export const DEFAULT_PALETTE: MarkPalette = {
  mark: "#fff4c2",
  fg: "#0a0a0a",
  varFg: "#6d28d9",
  varBg: "#f3efff",
  mono: MONO,
};
const markCss = (view: View, p: MarkPalette) =>
  view === "values"
    ? `[data-nudge-var]{background:${p.mark};color:${p.fg};border-radius:3px;box-shadow:0 0 0 2px ${p.mark}}`
    : `[data-nudge-var]{font-family:${p.mono || MONO};font-size:.86em;font-weight:500;color:${p.varFg};background:${p.varBg};border-radius:4px;padding:1px 4px}`;

/**
 * Reads the mark colours from an element's CSS variables, falling back to the defaults for any that is unset.
 * @param el - The element (inside the admin's root).
 * @returns The palette.
 */
const readPalette = (el: Element): MarkPalette => {
  const style = getComputedStyle(el);
  // A value goes into a <style>: never let it close the element or the rule.
  const read = (name: string, fallback: string) =>
    style
      .getPropertyValue(name)
      .trim()
      .replace(/[<>{};]/g, "") || fallback;
  return {
    mark: read("--nudge-mark", DEFAULT_PALETTE.mark),
    fg: read("--nudge-fg", DEFAULT_PALETTE.fg),
    varFg: read("--nudge-var-fg", DEFAULT_PALETTE.varFg),
    varBg: read("--nudge-var-bg", DEFAULT_PALETTE.varBg),
    mono: read("--nudge-mono", MONO),
  };
};

/**
 * A data field's label in the playground: the step's own (`preview.labels`), or the key in words ("trialEnds" is
 * "Trial ends", "first_name" is "First name"; an acronym such as "URL" keeps its case).
 * @param key - The key of `data`.
 * @param labels - The step's `preview.labels` (optional).
 * @returns The label.
 */
export function fieldLabel(key: string, labels?: Record<string, string>): string {
  const own = labels?.[key];
  if (own) return own;
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_.-]+/)
    .filter(Boolean)
    .map((w) => (w.length > 1 && w === w.toUpperCase() ? w : w.toLowerCase()))
    .join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

type View = "values" | "variables";
/** What the admin typed: `name` undefined until edited (the server then uses the step's, or the admin's own). */
interface SampleState {
  name: string | undefined;
  user: Record<string, unknown>;
  data: Record<string, unknown>;
  organization: { name?: string; slug?: string };
}

const sampleOf = (entry: NudgeEmailEntry): SampleState => ({
  name: entry.step.preview?.name,
  user: { ...entry.step.preview?.user },
  data: { ...entry.step.preview?.data },
  organization: { ...entry.step.preview?.organization },
});

/**
 * The html shown in the frame: the marked html when every value was found, in the chosen view, with its highlight.
 * @param html - The rendered html.
 * @param marked - The html with marks, or null.
 * @param view - "values" or "variables".
 * @param palette - The mark colours, or null for no highlight style (`unstyled`) (default: the light defaults,
 * optional).
 * @returns The html for the frame.
 */
export function frameHtml(
  html: string,
  marked: string | null | undefined,
  view: View,
  palette: MarkPalette | null = DEFAULT_PALETTE,
): string {
  if (!marked) return html;
  const shown =
    view === "variables" ? marked.replace(MARK, (_, open, path, close) => `${open}{${path}}${close}`) : marked;
  // At the end, not before the doctype: a style there would put the email in quirks mode.
  return palette ? `${shown}<style>${markCss(view, palette)}</style>` : shown;
}

/**
 * A subject or a plain text with its values highlighted, or named in Variables mode.
 * @param parts - The parts, or null when the values could not be found.
 * @param fallback - The text as rendered.
 * @param view - "values" or "variables".
 * @returns The nodes.
 */
function Marked({ parts, fallback, view }: { parts: MarkPart[] | null | undefined; fallback: string; view: View }) {
  const cx = useCx();
  if (!parts) return <>{fallback}</>;
  return (
    <>
      {parts.map((p, i) =>
        p.path === undefined ? (
          p.text
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one render never move.
          <span key={i} className={cx(`nudge-var nudge-var--${view}`)} title={`{${p.path}}`}>
            {view === "variables" ? `{${p.path}}` : p.text}
          </span>
        ),
      )}
    </>
  );
}

/**
 * Two or more buttons, one pressed: a segmented control. Buttons, not radios, so arrow keys change nothing.
 * @returns The control.
 */
function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  wide = false,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (value: T) => void;
  wide?: boolean;
}) {
  const cx = useCx();
  return (
    <fieldset className={cx(`nudge-segmented${wide ? " nudge-segmented--wide" : ""}`)} aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </fieldset>
  );
}

/**
 * When a step is sent, in words: "5 days after signup".
 * @param seq - The sequence.
 * @param after - The step's delay.
 * @param l - The labels.
 * @param locale - The BCP 47 tag (optional).
 * @returns The text.
 */
function sentWhen(seq: SequenceInfo, after: NudgeEmailEntry["step"]["after"], l: Labels, locale?: string) {
  const s = seq.start;
  const start = !s
    ? l.startWordCandidates
    : s.event === "signup"
      ? l.startWordSignup
      : fill(s.kind === "first" ? l.startWordFirst : l.startWordLast, { event: s.event });
  return fill(l.whenSentValue, { delay: durationText(after, locale), start });
}

/**
 * Every email of the sequences in a playground: pick one, render it with sample values (each editable) or a real
 * person's data, in a language, on a desktop or a phone width, with its values highlighted or named, and send it to
 * yourself.
 * @param client - The admin client.
 * @param l - The labels.
 * @param locale - The BCP 47 tag (optional).
 * @param email - The email shown first, "<sequence>.<step>" (optional).
 * @param onEmailChange - Called with the email shown (optional).
 * @returns The emails tab.
 */
export function EmailsTab({ client, l, locale, email, onEmailChange }: TabProps) {
  const { sequences } = useAdminData();
  return (
    <Loaded query={sequences} l={l} isEmpty={(d) => emailsOf(d.sequences).length === 0}>
      {(d) => (
        <Playground
          entries={emailsOf(d.sequences)}
          sendToUnverified={Boolean(d.sendToUnverified)}
          client={client}
          l={l}
          locale={locale}
          email={email}
          onEmailChange={onEmailChange}
        />
      )}
    </Loaded>
  );
}

function Playground({
  entries,
  sendToUnverified,
  client,
  l,
  locale,
  email,
  onEmailChange,
}: Pick<TabProps, "client" | "l" | "locale" | "email" | "onEmailChange"> & {
  entries: NudgeEmailEntry[];
  sendToUnverified: boolean;
}) {
  const cx = useCx();
  const [current, setCurrent] = useState(email);
  useEffect(() => setCurrent(email), [email]);
  const entry = entries.find((e) => e.key === current) ?? entries[0];
  const [forReal, setForReal] = useState(false);
  const [edited, setEdited] = useState<{ key: string; sample: SampleState } | null>(null);
  const sample = edited?.key === entry.key ? edited.sample : sampleOf(entry);
  const [lang, setLang] = useState("");
  const [device, setDevice] = useState<"desktop" | "phone">("desktop");
  const [view, setView] = useState<View>("values");
  const [draft, setDraft] = useState("");
  const person = useNudgePerson(client);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [height, setHeight] = useState<number>();
  const root = useRef<HTMLDivElement>(null);
  const unstyled = cx("x") === undefined;
  const [palette, setPalette] = useState(DEFAULT_PALETTE);
  // Read after each render: the scheme may change under the admin (a theme toggle, the OS). Same values, no update.
  useEffect(() => {
    if (unstyled || !root.current) return;
    const next = readPalette(root.current);
    setPalette((p) => (JSON.stringify(p) === JSON.stringify(next) ? p : next));
  });

  // Typing waits for a pause before rendering again; another email renders at once, with its own values.
  const inputs = { key: entry.key, sample, lang };
  const [settled, setSettled] = useState(inputs);
  const inputsKey = JSON.stringify(inputs);
  useEffect(() => {
    const t = setTimeout(() => setSettled(JSON.parse(inputsKey)), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [inputsKey]);
  const used = settled.key === entry.key ? settled : inputs;
  // Typed but not rendered yet: a test now would not be what the screen shows.
  const unsettled = used === settled && JSON.stringify(settled) !== inputsKey;

  const userId = forReal && person.data && !person.loading && !person.error ? person.data.user.id : undefined;
  const ref: StepRef = { sequence: entry.sequence.id, step: entry.step.id, marks: true };
  if (used.lang) ref.locale = used.lang;
  if (forReal) {
    if (userId) ref.userId = userId;
  } else {
    const org = Object.fromEntries(Object.entries(used.sample.organization).filter(([, v]) => v !== undefined));
    ref.sample = {
      data: used.sample.data,
      ...(used.sample.name === undefined ? {} : { name: used.sample.name }),
      ...(Object.keys(used.sample.user).length ? { user: used.sample.user } : {}),
      ...(entry.sequence.scope === "organization" && Object.keys(org).length ? { organization: org } : {}),
    };
  }
  const preview = useNudgeEmailPreview(client, ref);

  const pick = (key: string) => {
    setCurrent(key);
    setTest(null);
    setHeight(undefined);
    onEmailChange?.(key);
  };
  const edit = (next: Partial<SampleState>) => setEdited({ key: entry.key, sample: { ...sample, ...next } });
  const find = (e: FormEvent) => {
    e.preventDefault();
    person.lookup(draft);
  };
  const sendTest = async () => {
    setTest(null);
    try {
      await preview.sendTest();
      const to = !forReal && preview.data?.to;
      setTest({ ok: true, message: to ? fill(l.testSentTo, { email: to }) : l.testSent });
    } catch (err) {
      setTest({ ok: false, message: errorMessage(err) });
    }
  };

  const rules = sequenceRules(entry.sequence, l, sendToUnverified);
  const strings = Object.entries(sample.data).filter(([, v]) => typeof v === "string") as [string, string][];
  // The name has its own field; id and email stay the admin's.
  const userStrings = Object.entries(sample.user).filter(
    ([k, v]) => typeof v === "string" && !["name", "id", "email"].includes(k),
  ) as [string, string][];
  const data = preview.data;
  const from = data?.from ?? "";
  const fromName = from.match(/^(.*?)\s*<(.+)>$/);
  const sized: CSSProperties | undefined = height ? { height } : undefined;
  const unmapped =
    data?.marked &&
    ((data.html && !data.marked.html) || !data.marked.subject || (!data.html && data.text && !data.marked.text));

  return (
    <div className={cx("nudge-emails")} ref={root}>
      <fieldset className={cx("nudge-segmented nudge-picker")} aria-label={l.emails}>
        {entries.map((e) => (
          <button key={e.key} type="button" aria-pressed={e.key === entry.key} onClick={() => pick(e.key)}>
            <span className={cx("nudge-muted")}>{e.sequence.label ?? e.sequence.id} · </span>
            {delayLabel(e.step.after, l.day)}
          </button>
        ))}
      </fieldset>

      <div className={cx("nudge-emails-body")}>
        <section className={cx("nudge-card nudge-play")} aria-label={l.playground}>
          <h3 className={cx("nudge-card-title")}>{l.playground}</h3>
          <div className={cx("nudge-field")}>
            <span className={cx("nudge-field-label")}>{l.renderFor}</span>
            <Segmented
              label={l.renderFor}
              value={forReal ? "real" : "sample"}
              options={[
                ["sample", l.sampleValues],
                ["real", l.realPerson],
              ]}
              onChange={(v) => setForReal(v === "real")}
              wide
            />
          </div>

          {forReal ? (
            <form className={cx("nudge-field")} onSubmit={find}>
              <label className={cx("nudge-field-label")} htmlFor={`${entry.key}-person`}>
                {l.emailAddress}
              </label>
              <div className={cx("nudge-inline")}>
                <input
                  id={`${entry.key}-person`}
                  className={cx("nudge-input")}
                  type="email"
                  placeholder={l.findPlaceholder}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  required
                />
                <button type="submit" className={cx("nudge-btn")}>
                  {l.find}
                </button>
              </div>
              {person.error && (
                <p className={cx("nudge-note nudge-note--error")} role="alert">
                  {person.error.message}
                </p>
              )}
              {person.data && !person.error && (
                <p className={cx("nudge-person-pick")}>
                  <strong>{person.data.user.name || person.data.user.email}</strong>
                  <span className={cx("nudge-muted")}>{person.data.user.email}</span>
                </p>
              )}
            </form>
          ) : (
            <>
              <label className={cx("nudge-field")}>
                <span className={cx("nudge-field-label")}>{l.name}</span>
                <input
                  className={cx("nudge-input")}
                  value={sample.name ?? ""}
                  placeholder={l.nameFallback}
                  onChange={(e) => edit({ name: e.target.value })}
                />
              </label>
              {userStrings.map(([k, v]) => (
                <label key={`user.${k}`} className={cx("nudge-field")}>
                  <span className={cx("nudge-field-label")}>{fieldLabel(k, entry.step.preview?.labels)}</span>
                  <input
                    className={cx("nudge-input")}
                    value={v}
                    onChange={(e) => edit({ user: { ...sample.user, [k]: e.target.value } })}
                  />
                </label>
              ))}
              {strings.map(([k, v]) => (
                <label key={k} className={cx("nudge-field")}>
                  <span className={cx("nudge-field-label")}>{fieldLabel(k, entry.step.preview?.labels)}</span>
                  <input
                    className={cx("nudge-input")}
                    value={v}
                    onChange={(e) => edit({ data: { ...sample.data, [k]: e.target.value } })}
                  />
                </label>
              ))}
              {entry.sequence.scope === "organization" && (
                <>
                  <label className={cx("nudge-field")}>
                    <span className={cx("nudge-field-label")}>{l.organizationName}</span>
                    <input
                      className={cx("nudge-input")}
                      value={sample.organization.name ?? ""}
                      placeholder="Sample organization"
                      onChange={(e) => edit({ organization: { ...sample.organization, name: e.target.value } })}
                    />
                  </label>
                  <label className={cx("nudge-field")}>
                    <span className={cx("nudge-field-label")}>{l.organizationSlug}</span>
                    <input
                      className={cx("nudge-input")}
                      value={sample.organization.slug ?? ""}
                      placeholder="sample"
                      onChange={(e) => edit({ organization: { ...sample.organization, slug: e.target.value } })}
                    />
                  </label>
                </>
              )}
            </>
          )}

          <label className={cx("nudge-field")}>
            <span className={cx("nudge-field-label")}>{l.language}</span>
            <input
              className={cx("nudge-input")}
              value={lang}
              placeholder={entry.step.preview?.locale ?? l.languageDefault}
              onChange={(e) => setLang(e.target.value.trim())}
            />
          </label>

          <dl className={cx("nudge-facts")}>
            <div>
              <dt>{l.whenSent}</dt>
              <dd>{sentWhen(entry.sequence, entry.step.after, l, locale)}</dd>
            </div>
            <div>
              <dt>{l.stops}</dt>
              <dd>{rules.stops}</dd>
            </div>
            <div>
              <dt>{l.category}</dt>
              <dd>{entry.step.category === "marketing" ? l.categoryMarketing : l.categoryTransactional}</dd>
            </div>
            <div>
              <dt>{l.stepId}</dt>
              <dd>
                <code className={cx("nudge-id")}>{entry.key}</code>
              </dd>
            </div>
          </dl>

          <div className={cx("nudge-play-foot")}>
            <button
              type="button"
              className={cx("nudge-btn nudge-btn--primary nudge-btn--block")}
              disabled={(forReal && !userId) || unsettled || preview.loading || !preview.data}
              onClick={sendTest}
            >
              {l.sendTest}
            </button>
            {test && (
              <span className={cx(test.ok ? "nudge-muted" : "nudge-bad")} role="status">
                {test.message}
              </span>
            )}
          </div>
        </section>

        <section className={cx("nudge-card nudge-mail")} aria-label={l.emailPreview}>
          <div className={cx("nudge-mail-head")}>
            <span className={cx("nudge-avatar")} aria-hidden="true">
              {(fromName?.[1] || from || "?").trim().charAt(0).toUpperCase()}
            </span>
            <div className={cx("nudge-mail-who")}>
              <span>
                <strong>{fromName ? fromName[1] : from}</strong>{" "}
                {fromName && <span className={cx("nudge-muted")}>&lt;{fromName[2]}&gt;</span>}
              </span>
              <span className={cx("nudge-muted")}>
                {l.to} {data?.to ?? "…"} {!forReal && l.sampleNote}
              </span>
            </div>
            <Segmented
              label={l.desktop}
              value={device}
              options={[
                ["desktop", l.desktop],
                ["phone", l.phone],
              ]}
              onChange={(v) => {
                setDevice(v);
                setHeight(undefined);
              }}
            />
            <Segmented
              label={l.variables}
              value={view}
              options={[
                ["values", l.values],
                ["variables", l.variables],
              ]}
              onChange={setView}
            />
          </div>
          {preview.error ? (
            <p className={cx("nudge-note nudge-note--error nudge-mail-note")} role="alert">
              {preview.error.message}
            </p>
          ) : !data ? (
            <p className={cx("nudge-note nudge-mail-note")}>{l.loading}</p>
          ) : (
            <>
              <p className={cx("nudge-mail-subject")}>
                <Marked parts={data.marked?.subject} fallback={data.subject} view={view} />
              </p>
              {unmapped && <p className={cx("nudge-note nudge-mail-note")}>{l.unmapped}</p>}
              <div className={cx("nudge-mail-well")}>
                {data.html ? (
                  <iframe
                    key={device}
                    className={cx(`nudge-frame nudge-frame--${device}`)}
                    sandbox="allow-same-origin"
                    srcDoc={frameHtml(data.html, data.marked?.html, view, unstyled ? null : palette)}
                    title={l.emailPreview}
                    style={sized}
                    onLoad={(e) => {
                      const h = contentHeight(e.currentTarget);
                      if (h) setHeight(h);
                    }}
                  />
                ) : (
                  <pre className={cx(`nudge-text nudge-frame--${device}`)}>
                    {data.text ? <Marked parts={data.marked?.text} fallback={data.text} view={view} /> : l.noBody}
                  </pre>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
