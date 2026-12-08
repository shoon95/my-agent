import { request } from '@/shared/api/client';

export type User = { id: number; email: string; name: string };
export type AuthResult = { user: User; token: string };

export const authApi = {
  signup: (body: { email: string; password: string; name: string; signupCode: string; device: string }) =>
    request<AuthResult>('/v1/auth/signup', { method: 'POST', body }),
  login: (body: { email: string; password: string; device: string }) =>
    request<AuthResult>('/v1/auth/login', { method: 'POST', body }),
  logout: (token: string) => request<{ ok: true }>('/v1/auth/logout', { method: 'POST', token }),
  me: (token: string) => request<{ user: User }>('/v1/me', { token }),
};
