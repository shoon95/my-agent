import type { AgentEvent, AgentRunner } from './agent/runner.ts';
import type { Message, Store } from './store.ts';

export const ASSISTANT_ID = 'assistant';

/** 지금은 비서 한 명. 기본 도구는 웹 검색과 페이지 읽기뿐이다(파일·명령 실행 없음). */
const ASSISTANT_TOOLS = ['WebSearch', 'WebFetch'] as const;

export type ChatOptions = {
  model: string;
  cwd: string;
  userName: string;
  timezone: string;
  /** 시스템 프롬프트에 붙일 기억 목록 */
  memoryBlock?: () => string;
  /** 답이 기록된 뒤 부른다(기억 추출 등). 기다리지 않는다. */
  onReply?: (userText: string, replyText: string) => void;
};

/** 저장된 세션 파일이 없어서(서버 이전·컨테이너 재생성 등) 이어 갈 수 없다는 오류인지 */
export function isMissingSession(e: Error): boolean {
  return /no conversation found|session[^\n]*not found|could not find session|ENOENT/i.test(e.message);
}

/** 봇 실행 오류를 사용자가 할 일이 보이는 문장으로 바꾼다. */
export function explainRunError(e: Error): string {
  if (/not logged in|\/login|authentication|invalid api key/i.test(e.message)) {
    return '서버가 Claude에 로그인되어 있지 않아요. 서버의 CLAUDE_CODE_OAUTH_TOKEN(맥에서 `claude setup-token`으로 발급)을 확인해 주세요.';
  }
  return `비서를 부르지 못했어요: ${e.message}`;
}

export type ChatEvent =
  | { type: 'user'; message: Message }
  | { type: 'text'; text: string }
  | { type: 'tool'; name: string }
  | { type: 'done'; message: Message }
  | { type: 'error'; message: string };

/**
 * 사용자 메시지를 비서에게 보내고 답을 기록한다.
 * 한 번에 하나씩 차례로 처리하고, 듣는 쪽(앱 연결)이 끊겨도 답은 끝까지 만들어 기록한다.
 */
export class ChatService {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly store: Store;
  private readonly runner: AgentRunner;
  private readonly opts: ChatOptions;

  constructor(store: Store, runner: AgentRunner, opts: ChatOptions) {
    this.store = store;
    this.runner = runner;
    this.opts = opts;
  }

  send(text: string, listener: (e: ChatEvent) => void = () => {}): Promise<Message | null> {
    const job = this.queue.then(() => this.run(text, listener));
    this.queue = job.catch(() => {});
    return job;
  }

  private async run(text: string, listener: (e: ChatEvent) => void): Promise<Message | null> {
    const emit = (e: ChatEvent) => {
      try {
        listener(e);
      } catch {
        // 듣는 쪽 오류(연결 끊김 등)는 답 만들기를 멈추지 않는다.
      }
    };
    const user = this.store.addMessage('user', text, ASSISTANT_ID);
    emit({ type: 'user', message: user });
    let resume = this.store.getSession(ASSISTANT_ID);
    let done: Extract<AgentEvent, { type: 'done' }> | null = null;
    for (let attempt = 0; attempt < 2 && !done; attempt++) {
      let received = false;
      try {
        for await (const e of this.runner.run({
          prompt: text,
          systemPrompt: this.systemPrompt(),
          model: this.opts.model,
          resume,
          allowedTools: ASSISTANT_TOOLS,
          cwd: this.opts.cwd,
        })) {
          received = true;
          if (e.type === 'done') done = e;
          else if (e.type === 'error') emit({ type: 'error', message: e.message });
          else emit(e);
        }
        break;
      } catch (e) {
        // 저장된 세션으로 이어 가다 실패하면(세션 파일이 사라진 경우 등) 세션을 지우고 새 대화로 한 번만 다시 한다.
        // 이미 답이 흘러나가기 시작했으면 다시 하지 않는다(같은 글이 두 번 보이지 않게).
        // 세션을 찾을 수 없다는 오류일 때만 그렇게 한다. 토큰 만료·일시 네트워크 오류로 멀쩡한 세션을 지우지 않는다.
        if (resume && attempt === 0 && !received && isMissingSession(e as Error)) {
          this.store.clearSession(ASSISTANT_ID);
          resume = undefined;
          continue;
        }
        emit({ type: 'error', message: explainRunError(e as Error) });
        return null;
      }
    }
    if (!done) return null;
    const finished = done;
    let reply: Message;
    try {
      // 세션 id, 사용량, 답을 한 번에 저장한다(중간에 실패하면 셋 다 남기지 않는다).
      reply = this.store.transaction(() => {
        this.store.setSession(ASSISTANT_ID, finished.sessionId);
        this.store.recordUsage('chat', finished.model, finished.usage, finished.costUsd);
        return this.store.addMessage('assistant', finished.text, ASSISTANT_ID);
      });
    } catch (e) {
      console.error('답 저장 실패:', e);
      emit({ type: 'error', message: '답을 저장하지 못했어요. 잠시 뒤 다시 보내 주세요.' });
      return null;
    }
    emit({ type: 'done', message: reply });
    this.opts.onReply?.(text, done.text);
    return reply;
  }

  private systemPrompt(): string {
    const now = new Date().toLocaleString('ko-KR', { timeZone: this.opts.timezone });
    return [
      `너는 ${this.opts.userName}의 개인 비서다. 한국어로 짧고 분명하게 답한다.`,
      '모르는 것은 추측하지 말고 웹 검색으로 확인하거나 모른다고 말한다.',
      `지금 시각: ${now} (${this.opts.timezone})`,
      this.opts.memoryBlock?.() ?? '',
    ]
      .filter(Boolean)
      .join('\n');
  }
}
