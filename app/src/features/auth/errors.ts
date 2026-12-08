import { ApiError } from '../../shared/api/client.ts';

/** 가입 실패를 어느 칸 아래에 보여 줄지 정한다. 칸을 모르면 field 없이 폼 아래에 보인다. */
export type SignupError = { field?: 'email' | 'password' | 'code'; message: string };

const SIGNUP_FIELDS: Record<string, SignupError['field']> = {
  bad_email: 'email',
  email_taken: 'email',
  weak_password: 'password',
  bad_signup_code: 'code',
};

export function signupError(e: unknown): SignupError {
  if (!(e instanceof ApiError)) return { message: '가입하지 못했어요.' };
  return { field: SIGNUP_FIELDS[e.code], message: e.message };
}

export function loginError(e: unknown): string {
  return e instanceof ApiError ? e.message : '로그인하지 못했어요.';
}
