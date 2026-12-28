// 폰 앱을 새로 깔지 않고 화면만 바꿀 묶음을 만든다. 개인용 앱을 만드는 컴퓨터에서 돌린다.
//   node personal/ops/phone-update.mjs <나갈 폴더> --apk <폰에 깔린 설치 파일> --key <서명 개인 키>
// 만든 폴더를 서버의 release/updates에 올린다. assets를 먼저, 이름이 지문인 json을 나중에 올린다.
import { execFileSync } from "node:child_process";
import {
  createHash,
  createPrivateKey,
  randomUUID,
  sign,
  verify,
  X509Certificate,
} from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

const stop = (why) => {
  console.error(why);
  process.exit(1);
};
const repo = resolve(import.meta.dirname, "../..");
const app = join(repo, "apps/mobile");
const certificate = join(app, "personal-update-cert.pem");
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { apk: { type: "string" }, key: { type: "string" } },
});
if (positionals.length !== 1 || !values.apk || !values.key)
  stop("쓰는 법: phone-update.mjs <나갈 폴더> --apk <파일> --key <파일>");
const [out, apk, key] = [positionals[0], values.apk, values.key].map((path) =>
  resolve(path),
);
if (existsSync(out)) stop("나갈 폴더가 이미 있어요: " + out);
if (!relative(repo, key).startsWith(".."))
  stop("서명 개인 키는 저장소 밖에 두어야 해요.");
if (!existsSync(certificate)) stop("서명 인증서가 없어요: " + certificate);
const env = {
  ...process.env,
  MOA_PERSONAL: "1",
  EXPO_PUBLIC_MOA: "1",
  NODE_ENV: "production",
  CI: "1",
  EXPO_NO_TELEMETRY: "1",
  SENTRY_DISABLE_AUTO_UPLOAD: "true",
};
for (const name of ["EXPO_PUBLIC_API_URL", "RAKAZO_IOS_BUNDLE_ID"])
  if (!env[name]) stop(name + "이 필요해요. 앱을 만들 때와 같은 값을 쓰세요.");
const run = (command, args, options) =>
  execFileSync(command, args, {
    cwd: app,
    env,
    encoding: "utf8",
    maxBuffer: 1e8,
    stdio: ["ignore", "pipe", "inherit"],
    ...options,
  });
if (run("git", ["status", "--porcelain"]).trim())
  stop("커밋하지 않은 변경이 있어요. 배포할 커밋을 그대로 꺼내 돌리세요.");

const tool = (name, args, options) =>
  run(join(app, "node_modules/.bin", name), args, options);
const { runtimeVersion } = JSON.parse(
  tool("expo-updates", ["runtimeversion:resolve", "--platform", "android"]),
);
const installed = run("unzip", ["-p", apk, "assets/fingerprint"]).trim();
if (installed !== runtimeVersion)
  stop(
    "화면만으로는 바꿀 수 없어요. 앱을 새로 만들어 깔아야 해요.\n" +
      `깔린 앱 ${installed}, 이 커밋 ${runtimeVersion}`,
  );

const exported = mkdtempSync(join(tmpdir(), "phone-update-"));
try {
  tool("expo", ["export", "--platform", "android", "--output-dir", exported], {
    stdio: ["ignore", "inherit", "inherit"],
  });
  const { bundle, assets } = JSON.parse(
    readFileSync(join(exported, "metadata.json"), "utf8"),
  ).fileMetadata.android;
  mkdirSync(join(out, "assets"), { recursive: true });
  const publish = (path) => {
    const data = readFileSync(join(exported, path));
    const hash = createHash("sha256").update(data).digest();
    const name = hash.toString("hex");
    writeFileSync(join(out, "assets", name), data);
    return {
      key: basename(path),
      contentType: "application/octet-stream",
      hash: hash.toString("base64url"),
      url: new URL("/app-update/assets/" + name, env.EXPO_PUBLIC_API_URL).href,
    };
  };
  const body = JSON.stringify({
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    runtimeVersion,
    launchAsset: publish(bundle),
    assets: assets.map(({ path, ext }) => ({
      ...publish(path),
      fileExtension: "." + ext,
    })),
    metadata: {},
    extra: {
      expoClient: JSON.parse(
        tool("expo", ["config", "--type", "public", "--json"]),
      ),
    },
  });
  const signature = sign(
    "RSA-SHA256",
    Buffer.from(body),
    createPrivateKey(readFileSync(key)),
  );
  const { publicKey } = new X509Certificate(readFileSync(certificate));
  if (!verify("RSA-SHA256", Buffer.from(body), publicKey, signature))
    stop("개인 키가 앱에 든 인증서와 맞지 않아요.");
  writeFileSync(
    join(out, runtimeVersion + ".json"),
    JSON.stringify({
      body,
      signature: `sig="${signature.toString("base64")}", keyid="main", alg="rsa-v1_5-sha256"`,
    }),
  );
  console.log(`만들었어요: ${out} (${runtimeVersion})`);
} finally {
  rmSync(exported, { recursive: true, force: true });
}
