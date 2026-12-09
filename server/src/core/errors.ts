/**
 * 규칙 코드가 던지는 오류의 종류. HTTP 상태 코드는 모른다(http.ts가 종류를 상태 코드로 바꾼다).
 * - invalid: 입력이 규칙에 맞지 않음
 * - unauthorized: 로그인이 없거나 맞지 않음
 * - forbidden: 로그인은 됐지만 할 수 없음
 * - not_found: 없거나 남의 것
 * - conflict: 지금 상태와 부딪힘(이미 있음, 이미 처리됨, 상한)
 * - too_many: 너무 자주 시도함
 * - unavailable: 서버 설정이 없어 지금은 할 수 없음(운영자가 설정해야 함)
 */
export type ErrorKind =
  | 'invalid'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'too_many'
  | 'unavailable';

/** 사용자에게 그대로 보여 줄 수 있는 오류. code는 앱이 분기할 때 쓰는 짧은 이름이다. */
export class AppError extends Error {
  readonly kind: ErrorKind;
  readonly code: string;

  constructor(kind: ErrorKind, code: string, message: string) {
    super(message);
    this.kind = kind;
    this.code = code;
  }
}

/** 없는 봇을 불렀다. 대화와 루틴이 같이 쓴다. */
export class UnknownBotError extends Error {}
