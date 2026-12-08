import { createHash } from 'node:crypto';
import type { ServerResponse } from 'node:http';

/** Server-Sent Events 응답을 연다. 반환한 함수로 이벤트를 보낸다(id를 주면 `id:` 줄을 붙인다). 연결이 끊겼으면 false. */
export function openSse(res: ServerResponse): (event: string, data: unknown, id?: string) => boolean {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  res.flushHeaders();
  return (event, data, id) => {
    if (res.destroyed || res.writableEnded) return false;
    res.write(`${id ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    return true;
  };
}

/** 세션(토큰 해시)별로 열린 이벤트 채널. 로그아웃하면 그 세션의 채널을 닫는다. */
export class SseChannels {
  private readonly channels = new Map<string, Set<ServerResponse>>();

  /** 채널을 등록한다. 돌려준 함수는 연결이 닫힐 때 부른다. */
  add(authorization: string | undefined, res: ServerResponse): () => void {
    const key = channelKey(authorization);
    const open = this.channels.get(key) ?? new Set<ServerResponse>();
    this.channels.set(key, open.add(res));
    return () => {
      open.delete(res);
      if (!open.size && this.channels.get(key) === open) this.channels.delete(key);
    };
  }

  /** 이 세션으로 열린 채널을 모두 닫는다. */
  closeSession(authorization: string | undefined): void {
    const key = channelKey(authorization);
    for (const res of this.channels.get(key) ?? []) res.end();
    this.channels.delete(key);
  }

  /** 열린 채널을 모두 닫는다. 끝나지 않는 연결이라 서버를 멈출 때 먼저 닫아야 한다. */
  closeAll(): void {
    for (const open of this.channels.values()) for (const res of open) res.end();
    this.channels.clear();
  }
}

/** 이벤트 채널을 세션별로 묶는 키. 토큰 원문을 들고 있지 않게 해시를 쓴다. */
function channelKey(header: string | undefined): string {
  return createHash('sha256')
    .update(header ?? '')
    .digest('hex');
}
