import { describe, expect, it } from "vitest";
import { type MarkInput, mapMarkers, markedHtml, withMarkers } from "../src/marks";

const marked = (value: unknown) => {
  const inputs: MarkInput[] = [];
  return { value: withMarkers(value, "data", inputs, "n0"), inputs };
};

describe("marks", () => {
  it("marks non-empty strings of plain objects three levels deep, nothing else", () => {
    const { value, inputs } = marked({
      city: "Lyon",
      empty: "",
      n: 3,
      list: ["a"],
      a: { b: { c: "deep", d: { e: "x" } } },
    });
    expect(inputs.map((i) => i.path)).toEqual(["data.city", "data.a.b.c"]);
    expect(value).toEqual({
      city: "xnudgen0m0x",
      empty: "",
      n: 3,
      list: ["a"],
      a: { b: { c: "xnudgen0m1x", d: { e: "x" } } },
    });
  });

  it("maps adjacent markers, and a field without values as one part", () => {
    const { inputs } = marked({ a: "Sam", b: "Lee" });
    expect(mapMarkers("Hi xnudgen0m0xxnudgen0m1x!", "Hi SamLee!", inputs)).toEqual([
      { text: "Hi " },
      { text: "Sam", path: "data.a" },
      { text: "Lee", path: "data.b" },
      { text: "!" },
    ]);
    expect(mapMarkers("Hello", "Hello", [])).toEqual([{ text: "Hello" }]);
    expect(mapMarkers("Hello", "Bye", [])).toBeNull();
  });

  it("refuses a value the template changed rather than guess", () => {
    const { inputs } = marked({ a: "Sam Lee" });
    expect(mapMarkers("Hi xnudgen0m0x", "Hi Sam", inputs)).toBeNull();
    expect(mapMarkers("Hi xnudgen0m0x", "Hi SAM LEE", inputs)).toBeNull();
  });

  it("wraps values in text only, never inside a tag", () => {
    expect(
      markedHtml([
        { text: '<a title="' },
        { text: "Sam", path: "user.name" },
        { text: '">' },
        { text: "Sam", path: "user.name" },
        { text: "</a>" },
      ]),
    ).toBe('<a title="Sam"><span data-nudge-var="user.name">Sam</span></a>');
  });

  it("tracks quotes: a `>` in an attribute value does not end the tag", () => {
    const html = markedHtml([
      { text: '<a title="Plan > Pro" href="https://x.test/?c=' },
      { text: "Lyon", path: "data.city" },
      { text: '">' },
      { text: "Lyon", path: "data.city" },
      { text: "</a>" },
    ]);
    expect(html).toBe(
      '<a title="Plan > Pro" href="https://x.test/?c=Lyon"><span data-nudge-var="data.city">Lyon</span></a>',
    );
  });

  it("leaves values in raw text elements alone (style, title), and wraps them again after the closing tag", () => {
    const html = markedHtml([
      { text: "<html><head><title>" },
      { text: "Sam", path: "user.name" },
      { text: "</title><style>.a{content:'<b>'} .x::after{content:\"" },
      { text: "Lyon", path: "data.city" },
      { text: '"}</STYLE></head><body>a < b ' },
      { text: "Lyon", path: "data.city" },
      { text: "</body></html>" },
    ]);
    expect(html).toBe(
      "<html><head><title>Sam</title><style>.a{content:'<b>'} .x::after{content:\"Lyon\"}</STYLE></head><body>a < b " +
        '<span data-nudge-var="data.city">Lyon</span></body></html>',
    );
  });
});
