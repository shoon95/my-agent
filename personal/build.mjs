import { build } from "esbuild";
import { resolve } from "node:path";
import { mkdirSync, copyFileSync, writeFileSync, readFileSync } from "node:fs";
const base = {
  bundle: true,
  nodePaths: [resolve("node_modules")],
  format: "esm",
  target: "es2023",
  alias: {
    // The upstream workspace and this standalone app may both have React installed.
    // Every component must use the same hook dispatcher as the renderer.
    react: resolve("node_modules/react"),
    "react-dom": resolve("node_modules/react-dom"),
    "@rakazo/contracts": resolve("../packages/contracts/src/index.ts"),
    // Only the part src/core.d.ts declares.
    "@rakazo/core": resolve("../packages/core/src/messages/sensitive-text.ts"),
    "@rakazo/ui-web": resolve("../packages/ui-web/src"),
    "@rakazo/ui-tokens": resolve("../packages/ui-tokens/src"),
  },
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
};
mkdirSync("dist/public", { recursive: true });
for (const [entry, out] of [
  ["src/server.ts", "server"],
  ["tests/check.ts", "check"],
]) {
  await build({
    ...base,
    platform: "node",
    entryPoints: [entry],
    outfile: "dist/" + out + ".mjs",
  });
}
await build({
  ...base,
  platform: "browser",
  minify: true,
  entryPoints: ["web/app.tsx"],
  outfile: "dist/public/app.js",
});
for (const f of ["index.html", "style.css"])
  copyFileSync("web/" + f, "dist/public/" + f);

writeFileSync(
  "dist/public/style.css",
  readFileSync("../packages/ui-tokens/src/tokens.css", "utf8") +
    readFileSync("web/style.css", "utf8"),
);
