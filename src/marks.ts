import { escapeHtml } from "./render";

/** A piece of a rendered subject or text: as is, or a value the template received, with its path (`user.name`). */
export interface MarkPart {
  text: string;
  path?: string;
}
/** Where each value went in a rendered email; null for a field where they could not all be found (see `markEmail`). */
export interface MarkedEmail {
  subject: MarkPart[] | null;
  /** The html with each value in text wrapped in `<span data-nudge-var="path">`; values in attributes stay as is. */
  html: string | null;
  text: MarkPart[] | null;
}
/** One string input of a template, its marker and its value. */
export interface MarkInput {
  path: string;
  value: string;
  marker: string;
}

const MAX_DEPTH = 3;
const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/**
 * Lists the non-empty strings of a value as paths ("data.city", "data.search.city"), plain objects only, three levels
 * deep at most, and returns the value with each of them replaced by its marker. Empty strings stay: a marker would
 * turn the template's fallback ("Hi there") into the branch with a value.
 * @param value - The value (a string, or a plain object).
 * @param path - Its path.
 * @param inputs - Collects the inputs.
 * @param nonce - Makes the markers unique to this render.
 * @param depth - The current depth (default 0, optional).
 * @returns The value with markers.
 */
export function withMarkers(value: unknown, path: string, inputs: MarkInput[], nonce: string, depth = 0): unknown {
  if (typeof value === "string") {
    if (!value) return value;
    // Letters and digits only: escaping, URL encoding and JSON leave a marker as it is.
    const marker = `xnudge${nonce}m${inputs.length}x`;
    inputs.push({ path, value, marker });
    return marker;
  }
  if (!isPlain(value) || depth >= MAX_DEPTH) return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, withMarkers(v, `${path}.${k}`, inputs, nonce, depth + 1)]),
  );
}

/**
 * Reads where each value went: `marked` is the field rendered with markers, `real` the same field rendered with the
 * values. Walks both side by side, each marker matching its value as is, HTML-escaped or URL-encoded; any other
 * difference (a value the template upper-cased, cut or reformatted) means the field cannot be mapped.
 * @param marked - The field rendered with markers.
 * @param real - The field rendered with the values.
 * @param inputs - The markers and their values.
 * @returns The parts of `real`, each value with its path, or null.
 */
export function mapMarkers(marked: string, real: string, inputs: MarkInput[]): MarkPart[] | null {
  const byMarker = new Map(inputs.map((i) => [i.marker, i]));
  const parts: MarkPart[] = [];
  let last = 0;
  // The markers are letters and digits, safe in a pattern; none is the prefix of another, each ends with "x".
  const pattern = inputs.length ? new RegExp(inputs.map((i) => i.marker).join("|"), "g") : null;
  for (const m of pattern ? marked.matchAll(pattern) : []) {
    const input = byMarker.get(m[0]) as MarkInput;
    if (m.index > last) parts.push({ text: marked.slice(last, m.index) });
    parts.push({ text: input.value, path: input.path });
    last = m.index + m[0].length;
  }
  if (last < marked.length) parts.push({ text: marked.slice(last) });
  const out: MarkPart[] = [];
  let pos = 0;
  for (const [i, part] of parts.entries()) {
    if (part.path === undefined) {
      if (!real.startsWith(part.text, pos)) return null;
      out.push(part);
      pos += part.text.length;
      continue;
    }
    const next = parts[i + 1];
    const forms = [...new Set([part.text, escapeHtml(part.text), encodeURIComponent(part.text)])];
    const found = forms.find(
      (f) =>
        real.startsWith(f, pos) && (next?.path !== undefined || !next || real.startsWith(next.text, pos + f.length)),
    );
    if (found === undefined) return null;
    out.push({ text: found, path: part.path });
    pos += found.length;
  }
  return pos === real.length ? out : null;
}

// Elements whose content is raw text (or never shown): a span there would show as text or break the element.
const RAW = new Set(["script", "style", "title", "textarea"]);

/**
 * Where the end of an html prefix stands: in text, inside a tag (quotes tracked, so a `>` in an attribute value does
 * not end it), or inside a raw text element. Fed piece by piece, it keeps its state between pieces.
 * @returns `feed(text)` and `inText()`.
 */
function htmlScanner() {
  let mode: "text" | "tag" | "raw" = "text";
  let quote: string | null = null;
  let name = "";
  let naming = false;
  let closing = false;
  let raw = "";
  let tail = "";
  const feed = (text: string) => {
    for (const c of text) {
      if (mode === "text") {
        if (c === "<") {
          mode = "tag";
          name = "";
          naming = true;
          closing = false;
          quote = null;
        }
        continue;
      }
      if (mode === "raw") {
        tail = (tail + c).slice(-(raw.length + 2)).toLowerCase();
        if (tail === `</${raw}`) {
          mode = "tag";
          name = raw;
          naming = true;
          closing = true;
          quote = null;
        }
        continue;
      }
      if (quote) {
        if (c === quote) quote = null;
        continue;
      }
      if (naming) {
        if (c === "/" && name === "" && !closing) {
          closing = true;
          continue;
        }
        if (/[a-zA-Z0-9-]/.test(c)) {
          name += c;
          continue;
        }
        naming = false;
        // "a < b" or "<3": a "<" that opens no tag is text.
        if (name === "" && !closing && c !== "!") {
          mode = "text";
          continue;
        }
      }
      if (c === '"' || c === "'") quote = c;
      else if (c === ">") {
        const tag = name.toLowerCase();
        if (!closing && RAW.has(tag)) {
          mode = "raw";
          raw = tag;
          tail = "";
        } else mode = "text";
      }
    }
  };
  return { feed, inText: () => mode === "text" };
}

/**
 * The html of mapped parts: a value in text is wrapped in a span the admin highlights or names; a value inside a tag
 * (an attribute, such as a link's href) or inside a raw text element (`title`, `style`, `script`, `textarea`) stays
 * as it is.
 * @param parts - The parts of the html.
 * @returns The html.
 */
export function markedHtml(parts: MarkPart[]): string {
  const scan = htmlScanner();
  let html = "";
  for (const p of parts) {
    const wrap = p.path !== undefined && scan.inText();
    html += wrap ? `<span data-nudge-var="${escapeHtml(p.path as string)}">${p.text}</span>` : p.text;
    scan.feed(p.text);
  }
  return html;
}
