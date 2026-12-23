// The app builds translate a macro only where they can follow it: a `t` handed on through an
// argument or a ref, or a message written straight inside `ph()`, ships as it is written, and the
// screen that reaches it throws or shows nothing. Vitest swaps the macros for stand-ins, so only
// the builds' own transform shows these. Name the text first, where `useLingui` gives `t`.
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(path.join(root, "apps/web/package.json"));
const babel = require("@babel/core");
const macros = require.resolve("@lingui/babel-plugin-lingui-macro");
const TAGS = new Set(["t", "msg"]);
const CALLS = new Set(["t", "msg", "ph", "plural", "select", "selectOrdinal"]);

/** The macros of one source file that a build leaves as they are written, with their lines. */
function untranslated(filename, source) {
  const left = [];
  const { ast } = babel.transformSync(source, {
    filename,
    babelrc: false,
    configFile: false,
    plugins: [macros],
    parserOpts: { plugins: ["typescript", ...(filename.endsWith("x") ? ["jsx"] : [])] },
    ast: true,
    code: false,
  });
  const report = (name, node) => left.push(`${filename}:${node.loc?.start.line} ${name}`);
  babel.traverse(ast, {
    TaggedTemplateExpression({ node }) {
      if (TAGS.has(node.tag.name)) report(node.tag.name, node);
    },
    CallExpression({ node, scope }) {
      const { name } = node.callee;
      if (CALLS.has(name) && !scope.hasBinding(name)) report(name, node);
    },
  });
  return left;
}

// The macro plugin looks for the Lingui config from the working directory.
process.chdir(root);

for (const [shape, body] of [
  ["a `t` taken as an argument", "const say = (t) => t`Hi`; say(t);"],
  ["a `t` read back from a ref", "const { t: _, ...rest } = { t }; { const { t } = rest; t`Hi`; }"],
  ["a message straight inside ph()", "t`Remove ${ph({ name: t`File` })}`;"],
]) {
  test(`finds ${shape}`, () => {
    const source = `import { ph } from "@lingui/core/macro";
      import { useLingui } from "@lingui/react/macro";
      function Screen() { const { t } = useLingui(); ${body} }`;
    assert.equal(untranslated("screen.ts", source).length, 1);
  });
}

test("the app builds translate every macro", () => {
  const sources = globSync("{apps,packages}/*/{app,components,lib,src}/**/*.{ts,tsx}", {
    cwd: root,
  })
    .filter((file) => !file.includes(".test."))
    .map((file) => [file, readFileSync(path.join(root, file), "utf8")])
    .filter(([, source]) => /from "@lingui\/(?:core|react)\/macro"/.test(source));
  assert(sources.length > 600, `Only ${sources.length} files use the macros`);
  assert.deepEqual(
    sources.flatMap(([file, source]) => untranslated(file, source)),
    [],
  );
});
