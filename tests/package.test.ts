import { expect, test } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { VERSION } from "../src/version";

test("package metadata is complete", () => {
  for (const k of ["repository", "homepage", "bugs", "keywords", "author", "license"]) expect(pkg).toHaveProperty(k);
  expect(pkg.exports["./package.json"]).toBe("./package.json");
  expect(pkg.sideEffects).toEqual(["**/*.css"]);
  expect(pkg.scripts.prepublishOnly).toContain("build");
  expect(pkg.publishConfig).toMatchObject({ access: "public", provenance: true });
});

test("the plugins' version is the package's", () => {
  expect(VERSION).toBe(pkg.version);
});
