import type { LoginAnswer, LoginRequest, SaveMode } from './api';

/**
 * 카드에 넣는 값. 카드 지역 상태에만 두고, 보내기를 누르면 서버로 보내기 전에 비운다.
 * 이 값은 로그·이벤트 상태·대화·기기 저장소 어디에도 넣지 않는다(오류 글에도 넣지 않는다).
 */
export type LoginForm = { username: string; password: string; code: string; save: SaveMode };

export const emptyForm: LoginForm = { username: '', password: '', code: '', save: 'session' };

/** 서버 검사와 같은 한도(server/src/modules/logins/service.ts의 parseValues) */
const MAX_VALUE = 512;
const MAX_CODE = 32;

export const needsUsername = (r: Pick<LoginRequest, 'fields'>) => r.fields.some((f) => f.name === 'username');

/** 칸 이름. 페이지가 정한 이름이 있으면 그것을, 없으면 기본 이름 */
/** 칸의 이름은 앱이 정한다. 사이트가 붙인 이름은 틀릴 수 있어(아이디 칸에 '비밀번호' 등) 이름으로 쓰지 않는다. */
export const FIELD_NAMES = { username: '아이디', password: '비밀번호', code: '인증 코드' } as const;
type FieldName = keyof typeof FIELD_NAMES;

/** 칸 위에 보일 이름: 앱이 정한 이름. 사이트가 다른 이름을 붙였으면 출처를 밝혀 뒤에 덧붙인다. */
export function fieldLabel(r: Pick<LoginRequest, 'fields'>, name: FieldName): string {
  const site = r.fields
    .find((f) => f.name === name)
    ?.label.replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  return site && site !== FIELD_NAMES[name] ? `${FIELD_NAMES[name]} (사이트 표기: ${site})` : FIELD_NAMES[name];
}

/** 보낼 값을 만든다. 맞지 않으면 사람이 읽는 이유(값은 넣지 않는다) */
export function toAnswer(r: Pick<LoginRequest, 'kind' | 'fields'>, f: LoginForm): { body: LoginAnswer } | { error: string } {
  if (r.kind === 'code') {
    const code = f.code.trim();
    if (!code) return { error: '인증 코드를 넣어 주세요.' };
    if (code.length > MAX_CODE || /\s/.test(code)) return { error: `인증 코드는 공백 없이 ${MAX_CODE}자까지예요.` };
    return { body: { code } };
  }
  const user = needsUsername(r);
  if (user && !f.username) return { error: '아이디를 넣어 주세요.' };
  if (!f.password) return { error: '비밀번호를 넣어 주세요.' };
  if (f.username.length > MAX_VALUE || f.password.length > MAX_VALUE) return { error: `${MAX_VALUE}자까지 넣을 수 있어요.` };
  return { body: { username: user ? f.username : '', password: f.password, save: f.save } };
}

/** 서버 오류 코드 → 보일 말. 서버 글을 그대로 보이지 않고 앱이 정한 말만 보인다(값이 섞일 일이 없게). */
export function answerError(code: string | null): string {
  switch (code) {
    case 'bad_login':
      return '아이디와 비밀번호를 다시 넣어 주세요.';
    case 'bad_code':
      return '인증 코드를 다시 넣어 주세요.';
    case 'bad_save':
      return '저장 방식을 다시 골라 주세요.';
    case 'secrets_unavailable':
      return '서버에 비밀번호를 저장할 준비가 안 됐어요. "로그인 상태만 기억"으로 보내 주세요.';
    case 'already_decided':
      return '이미 처리됐거나 끝난 요청이에요.';
    case 'not_found':
      return '없는 요청이에요.';
    case 'offline':
      return '서버에 연결하지 못했어요. 값을 다시 넣어 보내 주세요.';
    default:
      return '보내지 못했어요. 값을 다시 넣어 보내 주세요.';
  }
}

export type SendDeps = {
  /** 서버로 값을 보낸다. 값이 나가는 유일한 길이다. */
  answer: (id: number, body: LoginAnswer) => Promise<{ request: LoginRequest }>;
  /** 카드의 입력값을 비운다. */
  clear: () => void;
  /** 바뀐 요청(값 없음)을 상태에 넣는다. */
  received: (r: LoginRequest) => void;
};

/**
 * 값을 보낸다. 검사를 통과하면 서버로 보내기 전에 카드 입력을 먼저 비운다(실패해도 값은 다시 넣어야 한다).
 * 돌려주는 것: 오류면 보일 말과 오류 코드, 성공이면 null.
 */
export async function sendAnswer(r: LoginRequest, f: LoginForm, deps: SendDeps): Promise<{ error: string; code: string | null } | null> {
  const made = toAnswer(r, f);
  if ('error' in made) return { error: made.error, code: null };
  deps.clear();
  try {
    const { request } = await deps.answer(r.id, made.body);
    deps.received(request);
    return null;
  } catch (e) {
    const code = e && typeof e === 'object' && 'code' in e && typeof e.code === 'string' ? e.code : null;
    return { error: answerError(code), code };
  }
}
