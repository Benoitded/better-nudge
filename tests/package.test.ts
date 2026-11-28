import { expect, test } from "vitest";
import pkg from "../package.json" with { type: "json" };

test("package metadata is complete", () => {
  for (const k of ["repository", "homepage", "bugs", "keywords", "author", "license"]) expect(pkg).toHaveProperty(k);
  expect(pkg.exports["./package.json"]).toBe("./package.json");
  expect(pkg.sideEffects).toEqual(["**/*.css"]);
  expect(pkg.scripts.prepublishOnly).toContain("build");
  expect(pkg.publishConfig).toMatchObject({ access: "public", provenance: true });
});
