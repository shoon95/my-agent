import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const pageSchema = z.object({
  url: z.string(),
  tree: z.string().default(""),
  elements: z
    .array(
      z.object({
        ref: z.string(),
        role: z.string(),
        name: z.string(),
        value: z.string().optional(),
        options: z
          .array(z.object({ label: z.string() }).transform((o) => o.label))
          .optional(),
      }),
    )
    .default([]),
});
export type Page = {
  url: string;
  text: string;
  elements: z.infer<typeof pageSchema>["elements"];
};
export type PageAction =
  { kind: "click"; ref: string } | { kind: "fill"; ref: string; text: string };
export type PageCommand =
  | { command: "navigate"; url: string }
  | { command: "snapshot"; query?: string }
  | { command: "act"; actions: [PageAction] };
/** 전용 브라우저에 명령 하나를 보내고 그 뒤의 화면을 돌려준다. */
export type Browse = (
  command: PageCommand,
  signal: AbortSignal,
) => Promise<Page>;
/** 제어권을 쥔 컴퓨터 하나. 본체 쪽 고정 코드가 명령마다 다시 확인한다. */
export type Control = {
  account: string;
  space: string;
  bot: string;
  lease: string;
};

/** 고정 코드를 본체 api 컨테이너에서 실행한다. 비밀번호가 담길 수 있는 stdout은 오류에 붙이지 않는다. */
export function naverPages(root: string, code: string) {
  return (control: Control): Browse =>
    (command, signal) =>
      new Promise((resolve, reject) => {
        const child = execFile(
          "docker",
          [
            "compose",
            "exec",
            "-T",
            "api",
            "node",
            "--input-type=module",
            "-e",
            readFileSync(join(code, "ops/naver-page.mjs"), "utf8"),
            "page",
          ],
          {
            cwd: join(root, "..", "rakazo-core"),
            timeout: 32000,
            maxBuffer: 1000000,
            signal,
          },
          (_, stdout) => {
            try {
              const { tree, ...page } = pageSchema.parse(JSON.parse(stdout));
              resolve({ ...page, text: tree });
            } catch {
              reject(new Error("naver page"));
            }
          },
        );
        child.stdin?.on("error", () => {});
        child.stdin?.end(JSON.stringify({ ...control, ...command }) + "\n");
      });
}
