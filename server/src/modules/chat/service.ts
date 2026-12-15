import type { AgentDefinitionLite, AgentEvent, AgentRunner, ToolKit } from '../../adapters/claude/runner.ts';
import { AppError, UnknownBotError } from '../../core/errors.ts';
import type { ApprovalService } from '../approvals/service.ts';
import type { Message, MessageSource, Store } from '../messages/store.ts';
import type { Run, RunStore } from '../runs/store.ts';
import type { TaskStore } from '../tasks/store.ts';
import { ASSISTANT_ID, type ChatBot, FALLBACK_BOT } from './bot.ts';
import { explainRunError, isMissingSession } from './errors.ts';
import type { ChatEvent } from './events.ts';
import { Limit } from './limit.ts';
import { contextBlock, systemPrompt } from './prompt.ts';
import { toolGate } from './review.ts';

export { ASSISTANT_ID, type ChatBot } from './bot.ts';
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
  /** 있으면 실행마다 이 도구 묶음(예: 루틴 도구)을 봇에게 준다. */
  toolKit?: (run: ToolKitRun) => ToolKit;
  /** 있으면 실행마다 이 도구 묶음들(예: 스킬 도구)도 준다. */
  moreKits?: (run: ToolKitRun) => ToolKit[];
  /** 있으면 봇마다 프롬프트에 붙일 글(예: 켠 스킬 목록). 답하는 봇은 <맥락>에, 맡을 봇은 봇 정의 프롬프트에 붙인다. */
  botBlock?: (botId: string) => string;
  /** 있으면 실행마다 봇들(답하는 봇 botId와 맡을 봇들 botIds)이 고른 바깥 연결과 봇 브라우저를 도구 묶음으로 받는다. runId는 이 실행이다. */
  connectionKits?: (botIds: string[], botId: string, runId: number) => Promise<ToolKit[]>;
  /** 대화 실행 상태를 기록할 곳 */
  runs: RunStore;
  /** 동시에 돌 수 있는 실행 수(기본 3). 같은 봇의 실행은 이와 상관없이 항상 하나씩이다. */
  maxConcurrentRuns?: number;
  /** ask 단계 도구의 승인 요청. 없으면 그 도구는 거절한다. */
  approvals?: ApprovalService;
  /** review 단계 도구를 검토할 가벼운 모델. 없으면 바로 사용자에게 묻는다. */
  lightModel?: string;
  /** 모든 이벤트를 받는다(회원 이벤트 채널 등). 여기서 난 오류는 실행을 멈추지 않는다. */
  /** 방 실행이면 roomId도 준다(이벤트 채널에서 1:1 대화와 구분하도록). */
  onEvent?: (botId: string, runId: number, e: ChatEvent, roomId?: number) => void;
  /** 새 실행을 시작해도 되는지 본다. 안 되면 AppError를 던진다(예: 하루 사용 한도). */
  admit?: () => void;
};

/** 도구 묶음을 만들 때 넘기는 실행 정보 */
export type ToolKitRun = {
  /** 지금 답하는 봇 */
  botId: string;
  /** 이 회원에게 있는 봇인지 */
  hasBot: (id: string) => boolean;
  /** 사용자가 보낸 대화가 아닌 실행(루틴 등)이면 true. 묶음은 보기만 열어야 한다. */
  readOnly: boolean;
  directChat: boolean;
};

/** reply가 null이면 조용히(silentReply로) 끝나 남긴 답이 없다. */
type Answer = { reply: Message | null; run: Run | undefined };

export type SendOptions = {
  /** 메시지·실행에 남길 출처(기본 chat) */
  source?: MessageSource;
  /** 모델에 보낼 글. 없으면 저장한 글(text)을 그대로 보낸다. */
  prompt?: string;
  /**
   * 답이 이 글과 똑같으면(앞뒤 공백 제외) 대화에 아무것도 남기지 않는다: 답을 저장하지 않고 보낸 메시지도 지운다.
   * 지시와 글 조각은 보류하고 실제 답이 있거나 실패한 경우에만 지시를 공개한다.
   * 실행은 replyMessageId 없이 done으로 끝나고 done 이벤트는 보내지 않는다(푸시도 없다).
   */
  silentReply?: string;
  /** 사용자가 시키지 않았는데 봇이 먼저 시작한 실행이다(예약된 때가 된 루틴). 하루 자동 실행 상한에 센다. */
  proactive?: boolean;
  /**
   * prompt에 연결 서비스의 개인 내용(메일·일정 등)을 넣었으면 true. 처음부터 개인 내용을 읽은 실행으로 보고,
   * 바깥으로 보내는 도구를 검토로 올린다. 이어 가는 대화에도 표시가 남는다.
   */
  readPrivate?: boolean;
};

/**
 * 단톡방에서 봇 하나의 차례. 답은 방 메시지로 남기고, 세션은 이어 가지도 남기지도 않는다(방 대화를 프롬프트에 넣는다).
 * 차례(봇별 줄)·동시 실행 상한·도구 권한·승인·바깥 연결은 1:1 대화와 같다.
 */
export type RoomTurn = {
  roomId: number;
  /** 답할 방 메시지 seq(실행의 userMessageId로 남는다) */
  seq: number;
  /** 방 대화를 담은 글. <맥락> 블록 뒤에 붙여 보낸다. */
  prompt: string;
  /**
   * prompt에 넣은 방 메시지를 만든 실행 id. 그중 연결 서비스의 개인 내용을 읽은 실행이 있으면
   * 이 차례도 처음부터 바깥으로 보내는 도구를 올린다(앞 봇의 답에 개인 내용이 실려 있을 수 있어서).
   */
  fromRuns?: readonly number[];
  /** 답을 방 메시지로 저장하고 그 seq를 돌려준다. 실행 완료와 같은 트랜잭션 안에서 부른다. */
  saveReply: (botId: string, text: string, runId: number) => number;
  /** 저장 트랜잭션이 끝난 뒤, 끝난 run 이벤트보다 먼저 부른다(방 화면이 답을 먼저 받게). */
  afterSave?: () => void;
};

type RunInput = SendOptions & {
  source: MessageSource;
  text: string;
  userMessageId: number;
  runId: number;
  room?: RoomTurn;
};

/**
 * 사용자 메시지를 봇에게 보내고 답을 기록한다. 봇마다 대화 스레드와 세션이 따로다.
 * 같은 봇의 메시지는 차례로(저장된 세션을 하나씩 이어 가도록), 다른 봇끼리는 동시에 처리한다(maxConcurrentRuns까지).
 * 듣는 쪽(앱 연결)이 끊겨도 답은 끝까지 만들어 기록한다.
 */
export class ChatService {
  /** 봇마다 마지막으로 줄 선 실행 */
  private readonly lanes = new Map<string, Promise<unknown>>();
  private readonly limit: Limit;
  private readonly store: Store;
  private readonly runner: AgentRunner;
  private readonly opts: ChatOptions;

  constructor(store: Store, runner: AgentRunner, opts: ChatOptions) {
    this.store = store;
    this.runner = runner;
    this.opts = opts;
    this.limit = new Limit(opts.maxConcurrentRuns ?? 3);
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

  /** 새 실행을 시작할 수 있는지 본다(안 되면 AppError). send도 부르지만, 응답을 열기 전에 거절하려면 먼저 부른다. */
  admit(): void {
    this.opts.admit?.();
  }

  private hasBot(botId: string): boolean {
    try {
      this.bot(botId);
      return true;
    } catch (e) {
      if (e instanceof UnknownBotError) return false;
      throw e;
    }
  }

  /**
   * 사용자 메시지와 실행(queued)을 바로 기록하고 user·run 이벤트를 보낸 뒤, 봇의 차례를 기다려 답한다.
   * 이벤트 순서: user → run(queued) → run(running) → text·tool·task → done 또는 error → run(done·failed).
   * 시작할 수 없으면(admit) 아무것도 기록하지 않고 바로 던진다.
   */
  send(
    text: string,
    listener: (e: ChatEvent) => void = () => {},
    botId = ASSISTANT_ID,
    opts: SendOptions = {},
  ): Promise<Message | null> {
    const bot = this.bot(botId);
    this.admit();
    const source = opts.source ?? 'chat';
    const now = Date.now();
    const { user, run } = this.store.transaction(() => {
      const user = this.store.addMessage('user', text, bot.id, now, source);
      return { user, run: this.opts.runs.create(bot.id, user.id, now, source, opts.proactive) };
    });
    const emit = this.emitter(bot.id, run.id, listener);
    const input = { ...opts, source, text, userMessageId: user.id, runId: run.id };
    if (opts.silentReply !== undefined) {
      const release = this.store.holdMessage(user.id);
      emit({ type: 'run', run });
      let shown = false;
      return this.enqueue(bot, input, (e) => {
        if (e.type === 'text') return;
        if (!shown && (e.type === 'done' || e.type === 'error')) {
          shown = true;
          release();
          emit({ type: 'user', message: user });
        }
        emit(e);
      }).finally(release);
    }
    emit({ type: 'user', message: user });
    emit({ type: 'run', run });
    return this.enqueue(bot, input, emit);
  }

  /** 단톡방 차례 하나를 봇의 줄에 세우고, 끝난 실행(done·failed)을 돌려준다. 이벤트는 onEvent로만 간다(run → … → run). */
  async sendToRoom(botId: string, turn: RoomTurn): Promise<Run | undefined> {
    const bot = this.bot(botId);
    const run = this.opts.runs.create(bot.id, turn.seq, Date.now(), 'chat', false, turn.roomId);
    const emit = this.emitter(bot.id, run.id, () => {}, turn.roomId);
    emit({ type: 'run', run });
    const input = { source: 'chat' as const, text: turn.prompt, userMessageId: turn.seq, runId: run.id };
    await this.enqueue(bot, { ...input, room: turn }, emit);
    return this.opts.runs.get(run.id);
  }

  private emitter(botId: string, runId: number, listener: (e: ChatEvent) => void, roomId?: number) {
    return (e: ChatEvent) => {
      try {
        listener(e);
      } catch {
        // 듣는 쪽 오류(연결 끊김 등)는 답 만들기를 멈추지 않는다.
      }
      try {
        this.opts.onEvent?.(botId, runId, e, roomId);
      } catch {
        // 이벤트 채널 오류도 답 만들기를 멈추지 않는다.
      }
    };
  }

  /** 이 봇의 줄에 선 실행이 모두 끝난 뒤 fn을 돌린다(실행 중에 생긴 결과가 봇의 답보다 먼저 기록되지 않게). */
  afterRuns<T>(botId: string, fn: () => T): Promise<T> {
    return (this.lanes.get(botId) ?? Promise.resolve()).then(fn);
  }

  /** 봇의 줄 끝에 실행을 세운다. 같은 봇은 하나씩, 전체는 maxConcurrentRuns까지 돈다. */
  private enqueue(bot: ChatBot, input: RunInput, emit: (e: ChatEvent) => void): Promise<Message | null> {
    const job = (this.lanes.get(bot.id) ?? Promise.resolve()).then(() =>
      this.limit.run(() => this.run(bot, input, emit)),
    );
    const tail = job.catch(() => {});
    this.lanes.set(bot.id, tail);
    void tail.then(() => {
      if (this.lanes.get(bot.id) === tail) this.lanes.delete(bot.id);
    });
    return job;
  }

  /** 차례가 온 실행을 돌린다. 어떤 길로 끝나도 실행을 done 또는 failed로 닫고 마지막에 run 이벤트를 보낸다. */
  private async run(bot: ChatBot, input: RunInput, emit: (e: ChatEvent) => void): Promise<Message | null> {
    const { text, runId } = input;
    let failure = '';
    const fail = (message: string) => {
      failure = message;
      emit({ type: 'error', message });
    };
    let answer: Answer | null = null;
    try {
      // 줄 서 있는 동안 앞 실행이 한도를 넘겼을 수 있으니 모델을 부르기 직전에 다시 본다(넘었으면 그 이유로 실패).
      this.admit();
      const started = this.opts.runs.start(runId);
      if (started) emit({ type: 'run', run: started });
      answer = await this.answer(bot, input, emit, fail);
    } catch (e) {
      if (e instanceof AppError) fail(e.message);
      else {
        console.error('봇 실행 실패:', e);
        fail('봇을 실행하다 서버 오류가 났어요. 잠시 뒤 다시 보내 주세요.');
      }
    }
    // 실행이 끝났으니 남은 승인 요청은 만료로 닫는다. 늦게 누른 승인이 200으로 보이지 않게 한다.
    try {
      this.opts.approvals?.expireRun(runId);
    } catch (e) {
      console.error('남은 승인 요청 정리 실패:', e);
    }
    if (answer) {
      try {
        input.room?.afterSave?.();
      } catch (e) {
        console.error('방 답 알림 실패:', e);
      }
      if (answer.reply) emit({ type: 'done', message: answer.reply });
      if (answer.run) emit({ type: 'run', run: answer.run });
      // 루틴 지시에는 사용자가 새로 알려 준 것이 없으니 기억을 뽑지 않는다(가벼운 모델 호출도 아낀다).
      if (answer.reply && input.source === 'chat' && !input.room)
        this.opts.onReply?.(text, answer.reply.text);
      return answer.reply;
    }
    if (!failure) fail('봇이 답을 끝내지 못했어요. 다시 보내 주세요.');
    try {
      const failed = this.opts.runs.fail(runId, failure);
      if (failed) emit({ type: 'run', run: failed });
    } catch (e) {
      console.error('실행 상태 저장 실패:', e);
    }
    return null;
  }

  /** 봇을 불러 답을 만들고 저장한다. 실패하면 fail로 알리고 null. */
  private async answer(
    bot: ChatBot,
    input: RunInput,
    emit: (e: ChatEvent) => void,
    fail: (message: string) => void,
  ): Promise<Answer | null> {
    const { runId } = input;
    let resume = input.room ? undefined : this.store.getSession(bot.id);
    const running = new Map<string, number>();
    // 결과가 오지 않은 위임은 실패로 닫는다. error 이벤트보다 먼저 보내야 앱이 할 일을 '진행 중'으로 남기지 않는다.
    const closeRunning = () => {
      for (const id of running.values()) {
        const task = this.opts.tasks?.finish(id, false, '봇 실행이 중간에 끝나서 결과를 받지 못했어요.');
        if (task) emit({ type: 'task', task });
      }
      running.clear();
    };
    const block = this.opts.botBlock ?? (() => '');
    const agents = withBlocks(this.opts.bots?.delegates(bot.id), block);
    const run = {
      botId: bot.id,
      hasBot: (id: string) => this.hasBot(id),
      // 루틴이 보낸 실행은 루틴·스킬을 만들거나 바꾸지 못한다(루틴이 루틴을 끝없이 늘리지 않게).
      readOnly: input.source !== 'chat',
      directChat: input.source === 'chat' && !input.room,
    };
    const toolKits = [
      ...(this.opts.moreKits?.(run) ?? []),
      ...((await this.opts.connectionKits?.([bot.id, ...Object.keys(agents ?? {})], bot.id, runId)) ?? []),
    ];
    // 메일 같은 개인 내용을 읽었다는 표시는 대화 세션과 함께 남긴다. 이어 가는 대화는 모델이 앞에서 읽은 내용을
    // 볼 수 있어, 새 실행에서도 바깥으로 보내는 도구를 올려야 한다. 새 대화는 '읽지 않음'을 적고 시작한다.
    // 실행이 실패해 세션을 저장하지 못해도 읽은 순간 남긴다(넉넉히 올리는 쪽이 안전하다).
    // 단톡방은 세션을 잇지 않는 대신 앞 봇들의 답을 프롬프트에 넣으므로, 실행마다 표시해 그 답을 받는 차례를 올린다.
    const { room } = input;
    let done: Extract<AgentEvent, { type: 'done' }> | null = null;
    for (let attempt = 0; attempt < 2 && !done; attempt++) {
      let received = false;
      if (!room && !resume) this.store.setSessionReadPrivate(bot.id, false);
      // 지시에 개인 내용을 넣어 보낸 실행은 시작부터 읽은 것으로 적는다(모델이 처음부터 그 내용을 본다).
      if (!room && input.readPrivate) this.store.setSessionReadPrivate(bot.id, true);
      // 방 실행은 시작할 때 표시를 적는다. 앞 답에서 이어받았으면 이 실행도 읽은 것으로 적어,
      // 이 실행의 답을 받는 다음 봇에게도 이어진다(앞 답이 최근 메시지 범위에서 빠져도).
      const inherited = room ? this.store.runsReadPrivate(room.fromRuns ?? []) : false;
      if (room) this.store.setRunReadPrivate(runId, inherited);
      try {
        for await (const e of this.runner.run({
          prompt: `${contextBlock(bot, this.opts.timezone, this.opts.memoryBlock, block(bot.id))}\n\n${input.prompt ?? input.text}`,
          systemPrompt: systemPrompt(bot, this.opts.userName),
          model: bot.model || this.opts.model,
          resume,
          persistSession: input.room ? false : undefined,
          grants: bot.tools,
          cwd: this.opts.cwd,
          agents,
          toolKits,
          readPrivate: room
            ? inherited
            : input.readPrivate === true || (resume !== undefined && this.store.sessionReadPrivate(bot.id)),
          onReadPrivate: room
            ? () => this.store.setRunReadPrivate(runId, true)
            : () => this.store.setSessionReadPrivate(bot.id, true),
          gate: toolGate({ ...this.opts, runner: this.runner, store: this.store }, bot, runId, emit),
          toolKit: this.opts.toolKit?.(run),
        })) {
          received = true;
          if (e.type === 'done') done = e;
          else if (e.type === 'error') {
            closeRunning();
            fail(e.message);
          } else if (e.type === 'delegate') {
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
        break;
      } catch (e) {
        // 저장된 세션으로 이어 가다 실패하면(세션 파일이 사라진 경우 등) 세션을 지우고 새 대화로 한 번만 다시 한다.
        // 이미 답이 흘러나가기 시작했으면 다시 하지 않는다(같은 글이 두 번 보이지 않게).
        // 세션을 찾을 수 없다는 오류일 때만 그렇게 한다. 토큰 만료·일시 네트워크 오류로 멀쩡한 세션을 지우지 않는다.
        if (resume && attempt === 0 && !received && isMissingSession(e as Error)) {
          this.store.clearSession(bot.id);
          resume = undefined;
          continue;
        }
        closeRunning();
        fail(explainRunError(e as Error));
        return null;
      }
    }
    closeRunning();
    if (!done) return null;
    const finished = done;
    const silent = input.silentReply !== undefined && finished.text.trim() === input.silentReply;
    try {
      // 세션 id, 사용량, 답, 실행 완료를 한 번에 저장한다(중간에 실패하면 아무것도 남기지 않는다).
      return this.store.transaction(() => {
        if (!input.room) this.store.setSession(bot.id, finished.sessionId);
        this.store.recordUsage('chat', finished.model, finished.usage, finished.costUsd);
        if (input.room) {
          const seq = input.room.saveReply(bot.id, finished.text, runId);
          return { reply: null, run: this.opts.runs.finish(runId, seq) };
        }
        if (silent) {
          this.store.deleteMessage(input.userMessageId);
          return { reply: null, run: this.opts.runs.finish(runId, null) };
        }
        const reply = this.store.addMessage('assistant', finished.text, bot.id, Date.now(), input.source);
        return { reply, run: this.opts.runs.finish(runId, reply.id) };
      });
    } catch (e) {
      console.error('답 저장 실패:', e);
      fail('답을 저장하지 못했어요. 잠시 뒤 다시 보내 주세요.');
      return null;
    }
  }
}

/** 맡을 봇마다 그 봇의 글(켠 스킬 목록)을 프롬프트 끝에 붙인다. */
function withBlocks(
  agents: Record<string, AgentDefinitionLite> | undefined,
  block: (botId: string) => string,
): Record<string, AgentDefinitionLite> | undefined {
  if (!agents) return agents;
  return Object.fromEntries(
    Object.entries(agents).map(([id, a]) => {
      const extra = block(id);
      return [id, extra ? { ...a, prompt: `${a.prompt}\n${extra}` } : a];
    }),
  );
}
