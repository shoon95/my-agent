import type { LogEvent, SerializedError } from "./types.js";

/**
 * 로그 문맥에 이 표시를 켜면 그 작업이 남기는 줄에서 사람이 쓴 말이 섞일 수 있는 글을 지운다.
 * 임시 대화는 끝나면 지워지지만 로그는 남기 때문이다. id, 종류, 숫자, 스택의 코드 위치는 남긴다.
 */
export const OMIT_CONTENT = "content.omitted";

const OMITTED = "[omitted]";
/** 값이 코드가 정한 이름이나 id인 칸. 여기에 없는 글 칸은 모두 지운다. */
const NAMED_FIELD =
  /(?:^|\.)(?:id|kind|type|name|status|outcome|failure|trigger|provider|code|operation|procedure|failureKind|fingerprint)$|Id$/;
const NAME_VALUE = /^[\w.:/-]{1,200}$/;
const EVENT_FIELDS = new Set(["timestamp", "level", "message", "service.name", "error"]);

const isName = (value: unknown) => typeof value === "string" && NAME_VALUE.test(value);

export function omitContent(event: LogEvent): LogEvent {
  const kept: LogEvent = { ...event };
  for (const [key, value] of Object.entries(event)) {
    if (EVENT_FIELDS.has(key) || value === undefined || value === null) continue;
    if (typeof value === "number" || typeof value === "boolean" || value instanceof Date) continue;
    const names = Array.isArray(value) ? value : [value];
    if (NAMED_FIELD.test(key) && names.every(isName)) continue;
    kept[key] = OMITTED;
  }
  if (event.error) kept.error = withoutMessage(event.error);
  return kept;
}

/** 오류 글은 모델 회사나 사이트의 답을 그대로 담아 사람이 쓴 말을 되풀이할 수 있다. */
function withoutMessage(error: SerializedError): SerializedError {
  const frames = error.stack
    ?.split("\n")
    .filter((line) => /^\s+at /.test(line) && !error.message.includes(line.trim()));
  return {
    name: error.name,
    message: OMITTED,
    ...(error.code ? { code: error.code } : {}),
    ...(frames?.length ? { stack: [`${error.name}: ${OMITTED}`, ...frames].join("\n") } : {}),
    ...(error.cause ? { cause: withoutMessage(error.cause) } : {}),
  };
}
