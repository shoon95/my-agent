import { request } from '@/shared/api/client';

export type Bot = { id: string; name: string; title: string; description: string };

export const botsApi = {
  bots: (token: string) => request<{ bots: Bot[] }>('/v1/bots', { token }),
  updateBot: (token: string, botId: string, body: Partial<Pick<Bot, 'name'>>) =>
    request<{ bot: Bot }>(`/v1/bots/${botId}`, { method: 'PATCH', body, token }),
};
