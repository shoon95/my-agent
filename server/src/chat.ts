import type { AgentDefinitionLite, AgentEvent, AgentRunner } from './agent/runner.ts';
import type { Message, Store } from './store.ts';
import type { Task, TaskStore } from './tasks.ts';

export const ASSISTANT_ID = 'assistant';

/** 봇 정의가 없을 때(테스트 등) 쓰는 비서. 웹 검색과 페이지 읽기만 한다. */
const FALLBACK_BOT: ChatBot = {
  id: ASSISTANT_ID,
  name: '비서',
  systemPrompt: '',
  tools: ['WebSearch', 'WebFetch'],
  model: '',
};

/** 대화에 필요한 봇 정보. BotRegistry의 Bot이 이 모양을 채운다. */
export type ChatBot = { id: string; name: string; systemPrompt: string; tools: string[]; model: string };

export type ChatOptions = {
  model: string;
  cwd: string;
  userName: string;
  timezone: string;
  /** 시스템 프롬프트에 붙일 기억 목록 */
  memoryBlock?: () => string;
  /** 답이 기록된 뒤 부른다(기억 추출 등). 기다리지 않는다. */
  onReply?: (userText: string, replyText: string) => void;
  /** 봇 정의와 위임할 봇들. 없으면 비서 한 명으로 동작한다. */
  bots?: {
    get(id: string): ChatBot | undefined;
    delegates(id: string): Record<string, AgentDefinitionLite>;
  };
  /** 위임한 일을 기록할 곳 */
  tasks?: TaskStore;
  /** Claude 실행 환경변수(인증 정보 포함). 없으면 서버 프로세스 환경을 그대로 쓴다. */
  env?: () => Record<string, string | undefined>;
};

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
  | { type: 'task'; task: Task }
  | { type: 'done'; message: Message }
  | { type: 'error'; message: string };

export class UnknownBotError extends Error {}

/**
 * 사용자 메시지를 봇에게 보내고 답을 기록한다. 봇마다 대화 스레드와 세션이 따로다.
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

  /** 봇이 있는지 먼저 확인한다(없으면 UnknownBotError). */
  bot(botId: string): ChatBot {
    if (!this.opts.bots) {
      if (botId !== ASSISTANT_ID) throw new UnknownBotError(botId);
      return FALLBACK_BOT;
    }
    const bot = this.opts.bots.get(botId);
    if (!bot) throw new UnknownBotError(botId);
    return bot;
  }

  send(
    text: string,
    listener: (e: ChatEvent) => void = () => {},
    botId = ASSISTANT_ID,
  ): Promise<Message | null> {
    const bot = this.bot(botId);
    const job = this.queue.then(() => this.run(bot, text, listener));
    this.queue = job.catch(() => {});
    return job;
  }

  private async run(bot: ChatBot, text: string, listener: (e: ChatEvent) => void): Promise<Message | null> {
    const emit = (e: ChatEvent) => {
      try {
        listener(e);
      } catch {
        // 듣는 쪽 오류(연결 끊김 등)는 답 만들기를 멈추지 않는다.
      }
    };
    const user = this.store.addMessage('user', text, bot.id);
    emit({ type: 'user', message: user });
    const resume = this.store.getSession(bot.id);
    const running = new Map<string, number>();
    let done: Extract<AgentEvent, { type: 'done' }> | null = null;
    try {
      for await (const e of this.runner.run({
        prompt: `${this.contextBlock(bot)}\n\n${text}`,
        systemPrompt: this.systemPrompt(bot),
        model: bot.model || this.opts.model,
        resume,
        allowedTools: bot.tools,
        cwd: this.opts.cwd,
        agents: this.opts.bots?.delegates(bot.id),
        env: this.opts.env?.(),
      })) {
        if (e.type === 'done') done = e;
        else if (e.type === 'error') emit({ type: 'error', message: e.message });
        else if (e.type === 'delegate') {
          const task = this.opts.tasks?.start(e.bot, bot.id, e.title || e.prompt.slice(0, 60), e.prompt);
          if (task) {
            running.set(e.toolUseId, task.id);
            emit({ type: 'task', task });
          }
        } else if (e.type === 'delegate_done') {
          const id = running.get(e.toolUseId);
          const task = id !== undefined ? this.opts.tasks?.finish(id, e.ok, e.result) : undefined;
          running.delete(e.toolUseId);
          if (task) emit({ type: 'task', task });
        } else emit(e);
      }
    } catch (e) {
      emit({ type: 'error', message: explainRunError(e as Error) });
      return null;
    } finally {
      // 결과가 오지 않은 위임은 실패로 닫는다.
      for (const id of running.values()) {
        const task = this.opts.tasks?.finish(id, false, '봇 실행이 중간에 끝나서 결과를 받지 못했어요.');
        if (task) emit({ type: 'task', task });
      }
    }
    if (!done) return null;
    this.store.setSession(bot.id, done.sessionId);
    this.store.recordUsage('chat', done.model, done.usage, done.costUsd);
    const reply = this.store.addMessage('assistant', done.text, bot.id);
    emit({ type: 'done', message: reply });
    this.opts.onReply?.(text, done.text);
    return reply;
  }

  /** 바뀌지 않는 역할 설명. 세션을 이어 갈 때 SDK는 처음 시스템 프롬프트를 계속 쓰므로 바뀌는 정보는 넣지 않는다. */
  private systemPrompt(bot: ChatBot): string {
    const role =
      bot.id === ASSISTANT_ID
        ? `너는 ${this.opts.userName}의 개인 비서다.`
        : `너는 ${this.opts.userName}의 봇 팀원이다.`;
    return [
      `${role} 한국어로 짧고 분명하게 답한다.`,
      bot.systemPrompt,
      '모르는 것은 추측하지 말고 확인하거나 모른다고 말한다.',
      '매 메시지 앞의 <맥락> 블록에는 지금 이름·시각·기억이 들어 있다. 대화 앞부분과 다르면 <맥락>이 최신이다. <맥락> 블록 자체는 사용자에게 다시 말하지 않는다.',
    ]
      .filter(Boolean)
      .join('\n');
  }

  /** 매 메시지에 붙이는 최신 정보(이름, 시각, 기억). 이름을 바꾸거나 기억이 늘면 다음 메시지부터 바로 반영된다. */
  contextBlock(bot: ChatBot): string {
    const now = new Date().toLocaleString('ko-KR', { timeZone: this.opts.timezone });
    const lines = [
      bot.id === ASSISTANT_ID
        ? `너의 이름: ${bot.name} (사용자가 정한 이름. 자신을 소개하거나 이름을 물으면 이 이름으로 답한다)`
        : `너의 이름과 역할: ${bot.name}`,
      `지금 시각: ${now} (${this.opts.timezone})`,
      this.opts.memoryBlock?.() ?? '',
    ].filter(Boolean);
    return `<맥락>\n${lines.join('\n')}\n</맥락>`;
  }
}
