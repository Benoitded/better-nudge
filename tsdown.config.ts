import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    client: "src/client.ts",
    "react/index": "src/react/index.ts",
    "providers/index": "src/providers/index.ts",
  },
  format: "esm",
  dts: true,
  copy: [{ from: "src/react/styles.css", to: "dist/react" }],
});
