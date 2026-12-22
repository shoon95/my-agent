// My Agent에서는 Depot 동기화 검사 대신 이 저장소에서 실행하는 검사를 확인한다.
// Values two files must agree on where neither can import the other: another language, a
// stylesheet, a Compose file, or a package outside the other's dependency graph. Each pair reads
// both sides, so changing one alone fails here.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** The one capture of `pattern` in `file`; a missing or repeated match fails as a broken pair. */
function capture(file, pattern) {
  const text = readFileSync(path.join(root, file), "utf8");
  const matches = [...text.matchAll(new RegExp(pattern, `${pattern.flags.replace("g", "")}g`))];
  assert.equal(matches.length, 1, `${file} should match ${pattern} once; update this check`);
  return matches[0][1];
}

test("Android's recent-runs page size matches the API's", () => {
  assert.equal(
    capture(
      "apps/mobile/modules/rakazo-notifications/android/src/main/java/com/rakazo/notifications/RakazoNotificationService.kt",
      /const val RECENT_LIMIT = (\d+)/,
    ),
    capture("apps/api/src/threads/runs.ts", /const RECENT_LIMIT = (\d+);/),
  );
});

test("iOS file drop finds the composer by its test id", () => {
  assert.equal(
    capture(
      "apps/mobile/modules/rakazo-file-drop/ios/RakazoFileDropModule.swift",
      /static let composerID = "([^"]+)"/,
    ),
    capture("apps/mobile/components/composer/thread-composer.tsx", /testID="(chat-composer[^"]*)"/),
  );
});

test("the supervisor refuses a page browser request with the code adapters recognise", () => {
  assert.equal(
    capture("infra/sandboxes/supervisor/src/routes.ts", /code: "(invalid_browser_request)"/),
    capture(
      "packages/adapter-kit/src/sandbox-errors.ts",
      /export const INVALID_BROWSER_REQUEST = "([^"]+)";/,
    ),
  );
});

test("the updater's default project name is the one production Compose pins", () => {
  assert.equal(
    capture(
      "packages/core/src/deployment/compose-update.ts",
      /DEFAULT_COMPOSE_PROJECT_NAME = "([^"]+)";/,
    ),
    capture("infra/compose/docker-compose.prod.yml", /^name: (\S+)$/m),
  );
});

test("Kubernetes computers use the published Compose image repository", () => {
  const [image] = capture(
    "infra/compose/docker-compose.images.yml",
    /^ {4}image: (\$\{RAKAZO_COMPUTER_IMAGE:-[^}]+\}:\$\{RAKAZO_COMPUTER_IMAGE_TAG:-[^}]+\})$/m,
  )
    .match(/:-([^}]+)\}:\$\{RAKAZO_COMPUTER_IMAGE_TAG:-([^}]+)\}/)
    .slice(1);
  assert.equal(
    // Source/main deployments retain their development channel; published installs use stable.
    capture(
      "packages/adapters/src/providers/computer/kubernetes/kubernetes-sandbox.ts",
      /DEFAULT_COMPUTER_IMAGE = "([^"]+)";/,
    ).split(":")[0],
    image,
  );
});

test("개인 비서 PR과 main은 같은 읽기 전용 검사를 실행한다", () => {
  const { parse } = createRequire(path.join(root, "infra/updater/package.json"))("yaml");
  const source = readFileSync(path.join(root, ".github/workflows/personal.yml"), "utf8");
  const workflow = parse(source);
  assert.deepEqual(workflow.on, {
    pull_request: { branches: ["main"] },
    push: { branches: ["main"] },
  });
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.doesNotMatch(source, /secrets\s*(?:\.|\[)/i);
  for (const job of Object.values(workflow.jobs)) {
    assert.equal(job.permissions, undefined);
    for (const step of job.steps) {
      if (step.uses?.startsWith("actions/checkout@")) {
        assert.equal(step.with?.["persist-credentials"], false);
      }
    }
  }
  const commands = workflow.jobs.check.steps.map((step) => step.run);
  for (const command of ["npm run check", "npm test", "npm run test:flow"]) {
    assert.ok(commands.includes(command));
  }
});

test("remote computers install the same uv release as the Docker computer image", () => {
  const dockerfile = "infra/sandboxes/computer/Dockerfile";
  const desktop = "packages/adapters/src/computers/screens/linux-desktop.ts";
  assert.equal(
    capture(desktop, /const UV_VERSION = "([^"]+)";/),
    capture(dockerfile, /ARG UV_VERSION=(\S+)/),
  );
  for (const [arch, dockerArch] of [
    ["x86_64", "amd64"],
    ["aarch64", "arm64"],
  ]) {
    assert.equal(
      capture(desktop, new RegExp(`  ${arch}: "([0-9a-f]{64})"`)),
      capture(dockerfile, new RegExp(`${dockerArch}\\) uv_arch=${arch}; uv_sha256=([0-9a-f]{64})`)),
    );
  }
});
