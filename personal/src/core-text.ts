import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);

/** 본체 api 컨테이너에서 ops의 고정 코드를 돌린다. 개인 글은 args가 아니라 표준 입력으로 넘긴다. */
export function runInCore(
  cwd: string,
  script: string,
  args: string[],
  options: { timeout: number; maxBuffer: number },
) {
  return execute(
    "docker",
    [
      ...["compose", "exec", "-T", "api", "node", "--no-warnings"],
      ...["--experimental-transform-types", "--input-type=module", "-e"],
      ...[readFileSync(script, "utf8"), ...args],
    ],
    { cwd, ...options },
  );
}

const label = "공유한 글: ";
// 이모지가 반으로 잘리지 않게 글자 단위로 자른다.
const cut = (text: string, length: number) =>
  [...text].slice(0, length).join("");

// Text shared from another app is someone else's: say so to the person and the planner. A run's
// prompt holds it under the core's note (packages/contracts/src/threads/shared-text.prompt.ts).
function title(prompt: string) {
  const own = prompt.includes("\n<shared_text>\n")
    ? prompt.split("The user shared the text below from another app.")[0]
    : prompt;
  const [, after = ""] = prompt.split("<shared_text>\n");
  const [shared] = after.split("\n</shared_text>");
  return own.trim() || (shared && label + shared);
}

/** 본체 표에서 글이 든 칸과, 저장된 글을 보여 줄 글로 바꾸는 법. */
const tables = {
  messages: {
    column: "blocks",
    show(value: string) {
      const { text, shared } = JSON.parse(value);
      if (typeof text !== "string") return null;
      return cut((shared ? label : "") + text, 800);
    },
  },
  tasks: {
    column: "prompt",
    show: (value: string) => cut(title(value), 300),
  },
  memory_documents: {
    column: "content",
    show: (value: string) => cut(value, 900),
  },
  collection_records: {
    column: "values",
    show: (value: string) => JSON.stringify(JSON.parse(value)),
  },
};
/** 저장된 글과 그 자리. 본체의 암호문은 이 자리에서만 풀린다. */
export type Cell = {
  table: keyof typeof tables;
  rowId: string;
  owner: string;
  space: string;
  value: string | null;
};
// 본체 암호문의 모양은 packages/db/src/encryption/content-crypto.ts가 정한다.
const isSealed = ({ value }: Cell) => /^rkz1:[^:]+:/.test(value ?? "");
const hash = (cell: Cell) =>
  createHash("sha256").update(JSON.stringify(cell)).digest("base64");

function show({ table }: Cell, value: string | null) {
  try {
    return value === null ? null : tables[table].show(value);
  } catch {
    return null;
  }
}

async function open(cwd: string, code: string, cells: Cell[], timeout: number) {
  const running = runInCore(cwd, join(code, "ops/open-core-text.mjs"), [], {
    timeout,
    maxBuffer: 30000000,
  });
  const request = cells.map((c) => ({ ...c, column: tables[c.table].column }));
  // 명령이 다 받기 전에 끝나면 여기에도 오류가 온다. 실패는 아래 결과로 안다.
  running.child.stdin!.on("error", () => {}).end(JSON.stringify(request));
  const { stdout } = await running;
  return JSON.parse(stdout) as (string | null | false)[];
}

// 계정마다 지난번에 읽은 암호문의 글. 열쇠는 암호문과 그 자리의 해시라서 고친 글은 새로 연다.
const opened = new Map<string, Map<string, string | null>>();

/**
 * 저장된 글을 보여 줄 글로 바꾸는 함수를 준다. 풀지 못한 글은 null이다.
 * 처음 보는 암호문만 본체에 보내 풀고, 메모리에는 이번에 읽은 글만 남긴다.
 */
export async function openCells(
  cwd: string,
  code: string,
  account: string,
  cells: Cell[],
  timeout: number,
) {
  const before = opened.get(account);
  const now = new Map<string, string | null>();
  const fresh = new Map<string, Cell>();
  for (const cell of cells.filter(isSealed)) {
    const key = hash(cell);
    const known = before?.get(key);
    if (known === undefined) fresh.set(key, cell);
    else now.set(key, known);
  }
  if (fresh.size)
    try {
      const values = await open(cwd, code, [...fresh.values()], timeout);
      [...fresh].forEach(([key, cell], i) => {
        const value = values[i];
        // 열쇠가 풀리지 않은 글이다. 설정을 고치면 읽을 수 있게 다음에 또 묻는다.
        if (value !== false) now.set(key, show(cell, value));
      });
      if (values.includes(false))
        console.warn("private core text key unavailable");
    } catch {
      // 오류에 글이 섞일 수 있어 내용은 남기지 않는다. 다음 읽기에서 다시 연다.
      console.warn("private core text unavailable");
    }
  opened.set(account, now);
  return (cell: Cell) =>
    isSealed(cell) ? (now.get(hash(cell)) ?? null) : show(cell, cell.value);
}
