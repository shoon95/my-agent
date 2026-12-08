/** id는 서버가 붙였을 때만 있다(이벤트 채널). 다시 연결할 때 Last-Event-ID로 보낸다. */
export type SseEvent = { event: string; data: unknown; id?: string };

/**
 * 조각조각 들어오는 SSE 텍스트를 이벤트로 바꾼다. 이벤트는 빈 줄로 끝나고,
 * 한 조각에 이벤트가 반만 들어올 수 있어서 남은 부분은 다음 조각과 이어 붙인다.
 */
export class SseParser {
  private buffer = '';

  push(chunk: string): SseEvent[] {
    this.buffer += chunk.replace(/\r\n/g, '\n');
    const out: SseEvent[] = [];
    let end = this.buffer.indexOf('\n\n');
    while (end >= 0) {
      const block = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 2);
      const parsed = parseBlock(block);
      if (parsed) out.push(parsed);
      end = this.buffer.indexOf('\n\n');
    }
    return out;
  }
}

function parseBlock(block: string): SseEvent | null {
  let event = 'message';
  let id: string | undefined;
  const data: string[] = [];
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    else if (line.startsWith('id:')) id = line.slice(3).trim();
  }
  if (!data.length) return null;
  const raw = data.join('\n');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = raw;
  }
  return id ? { event, data: parsed, id } : { event, data: parsed };
}
