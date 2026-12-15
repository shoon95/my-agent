import type { Agent, AgentResult } from './agent.ts';
import { gitText, type Offer, OfferError, type Workspace } from './workspace.ts';

/** 한 작업의 전체 시간 상한 */
export const JOB_LIMIT_MS = 2 * 60 * 60_000;
/** 작업 API 요청 하나를 기다리는 최대 시간 */
export const API_TIMEOUT_MS = 15_000;
/** done·fail을 보내지 못했을 때 다시 보내는 간격(이만큼만 다시 보낸다) */
export const REPORT_RETRY_MS = [5_000, 15_000, 30_000, 60_000];
/** summary 상한(서버와 같다, 코드 포인트) */
export const SUMMARY_MAX = 4000;

type Timer = unknown;

export type JobDeps = {
  url: string;
  token: string;
  fetch: typeof fetch;
  setTimeout: (fn: () => void, ms: number) => Timer;
  clearTimeout: (t: Timer | undefined) => void;
  log: (line: string) => void;
  workspace: Pick<Workspace, 'prepare' | 'commit' | 'head' | 'push' | 'openPr' | 'remove' | 'keep'>;
  agent: Agent;
  model: string;
  pushMs: number;
  limitMs?: number;
  /** 받기 결과를 끝내 확인하지 못했을 때 스트림을 다시 연결한다(서버가 맡긴 작업을 다시 보내 맞춘다). */
  resync?: () => void;
};

/**
 * 멈추는 이유.
 * - gone(서버가 409·404: 넘어갔거나 끝남), cancel(회원이 멈춤): 그 뒤로는 push하지 않는다.
 *   이미 다른 작업자가 이 브랜치를 이어받았을 수 있어서, 늦게 올린 커밋이 그 작업자의 push를 막거나 섞이지 않게 한다.
 * - shutdown(SIGTERM): 작업은 아직 이 작업자 것이므로 마지막 변경을 임시 커밋·push한다.
 *   서버가 다른 작업자에게 넘기면 그 작업자가 이 지점부터 이어 간다. 서버에는 끝났다고 알리지 않는다.
 * - timeout(시간 상한): 변경을 올리고 실패로 알린다.
 */
type StopReason = 'gone' | 'cancel' | 'shutdown' | 'timeout';

type Running = {
  offer: Offer;
  abort: AbortController;
  stop?: StopReason;
  dir?: string;
  /** 마지막으로 push한 커밋. 준비 직후 HEAD로 시작한다(바뀐 것이 없으면 올리지 않게). */
  pushed?: string;
  /** 원격에 작업 브랜치가 없어 새로 만들었다. 그때 준비 직후 HEAD는 기본 브랜치 커밋이라 올린 작업이 아니다. */
  fresh?: boolean;
  base?: string;
  /** 보고 재시도를 기다리는 동안 깨우는 함수(종료·취소) */
  wake?: () => void;
  /** 종료 때 올리지 못한 변경이 있어 폴더를 남긴다. */
  keep?: boolean;
  /** 마지막 저장이 왜 올리지 못했나: 서버에 내 작업인지 확인하지 못함(check) 또는 커밋·push 실패(push) */
  unsaved?: 'check' | 'push';
  /** 마지막 저장을 시작했다. 그 뒤로 주기 push는 하지 않는다(마지막 저장이 기다리는 사이 끼어들지 않게). */
  final?: boolean;
  /** git 작업을 한 줄로 세운다(주기 push와 마무리가 겹치지 않게). */
  queue: Promise<unknown>;
  timers: Timer[];
  finished: Promise<void>;
  /** run이 끝났다(마무리·정리까지). 그 뒤로는 타이머를 새로 걸지 않는다. */
  ended?: boolean;
};

/** 작업 API 결과. invalid는 서버가 본문을 받지 않음(400·413·422: 다시 보내도 같다), error는 일시 오류(다시 보낸다). */
type PostResult = 'ok' | 'gone' | 'error' | 'invalid';

const wip = (id: number) => `wip: 작업 #${id} 진행 중 (자동)`;

/**
 * 작업자가 맡은 개발 작업을 한 번에 하나 실행한다.
 * 받기(accept) → 저장소 준비 → Claude 실행(주기 임시 커밋·push) → 마지막 커밋·push → PR → done.
 * 실패하면 fail, 취소·넘어가면 멈추고 정리만 한다.
 */
export class JobRunner {
  private readonly d: JobDeps;
  private current: Running | undefined;
  /** 하던 작업을 마무리하는 사이 온 다음 작업. 정리가 끝나면 받는다(가장 마지막 것 하나). */
  private next: Offer | undefined;
  private closing = false;

  constructor(deps: JobDeps) {
    this.d = deps;
  }

  /** 지금 하는 작업 번호 */
  get busy(): number | undefined {
    return this.current?.offer.id;
  }

  /** 스트림 이벤트(hello 제외)를 받는다. */
  onEvent(name: string, data: string): void {
    if (name === 'job') {
      const offer = parseOffer(data);
      if (offer) this.offer(offer);
      else this.d.log(`작업 이벤트 모양이 맞지 않아 무시해요(${data.length}자).`);
    } else if (name === 'job_cancel') {
      const job = this.current;
      const id = parseJson(data)?.id;
      if (this.next?.id === id) this.next = undefined;
      if (job && job.offer.id === id) {
        this.d.log(`작업 #${job.offer.id}을(를) 멈춰요(취소됨).`);
        this.halt(job, 'cancel');
      }
    } else this.d.log(`아직 처리하지 않는 이벤트를 받았어요: ${name} (${data.length}자)`);
  }

  /** 프로그램을 끌 때. 하던 작업의 마지막 변경을 올리고 정리될 때까지 기다린다. */
  async shutdown(): Promise<void> {
    this.closing = true;
    const job = this.current;
    if (!job) return;
    this.halt(job, 'shutdown');
    await job.finished;
  }

  private offer(offer: Offer): void {
    const cur = this.current;
    if (this.closing) return void this.d.log(`종료하는 중이라 작업 #${offer.id}은(는) 받지 않아요.`);
    if (this.next?.id === offer.id && offer.attempt <= this.next.attempt) return;
    if (cur?.offer.id === offer.id) {
      if (offer.attempt < cur.offer.attempt) return;
      // 같은 시도의 재연결이면 받기만 다시 알린다. 새 시도면 이전 폴더를 정리한 뒤 원격에서 다시 받는다.
      if (offer.attempt === cur.offer.attempt) return void this.post(cur, 'accept');
      this.halt(cur, 'gone');
    }
    // 하던 작업이 있으면 맡아 두었다가 정리가 끝나면 받는다(서버는 결과 보내기 응답 전에 다음 작업을 보낼 수 있다).
    // 그 사이 받기 시간이 지났으면 받기가 409로 끝나 시작하지 않는다.
    if (cur) {
      this.next = offer;
      return void this.d.log(
        `작업 #${cur.offer.id}을(를) 마무리하는 중이라 작업 #${offer.id}은(는) 끝난 뒤에 받아요.`,
      );
    }
    const done = Promise.withResolvers<void>();
    const job: Running = {
      offer,
      abort: new AbortController(),
      queue: Promise.resolve(),
      timers: [],
      finished: done.promise,
    };
    this.current = job;
    void this.run(job).finally(() => {
      job.ended = true;
      for (const t of job.timers) this.d.clearTimeout(t);
      if (this.current === job) this.current = undefined;
      done.resolve();
      const next = this.next;
      this.next = undefined;
      if (next && !this.closing) this.offer(next);
    });
  }

  private async run(job: Running): Promise<void> {
    const { offer } = job;
    const head = `작업 #${offer.id}`;
    // 받기는 저장소를 받기 전에 바로 한다(서버는 60초 안에 받지 않으면 다른 작업자에게 넘긴다).
    // 응답만 잃었을 수 있어(서버는 이미 받음으로 기록) 서버 오류면 다시 보낸다. 같은 작업의 받기는 다시 보내도 된다.
    const accepted = await this.retrying(job, () => this.post(job, 'accept'));
    if (accepted === 'error' && !job.stop && !this.closing) {
      // 끝내 확인하지 못했다. 스트림을 다시 붙이면 서버가 이 작업자에게 맡긴 작업을 다시 보내 맞춘다.
      this.d.log(`${head}을(를) 받았는지 확인하지 못해 서버와 다시 맞춰요.`);
      this.d.resync?.();
      return;
    }
    if (accepted !== 'ok') return this.d.log(`${head}을(를) 받지 못했어요(${accepted}).`);
    // 받는 사이 취소·종료가 왔으면 저장소를 받지 않는다.
    if (job.stop) return this.d.log(`${head}: 받는 사이 멈춰서 시작하지 않아요.`);
    this.d.log(`${head} "${offer.title}"을(를) 받았어요${offer.resume ? '(이어받기)' : ''}.`);
    try {
      let note: string;
      try {
        let fresh: boolean;
        ({ dir: job.dir, note, fresh } = await this.d.workspace.prepare(offer));
        job.fresh = fresh;
        job.base = await this.d.workspace.head(job.dir);
        job.pushed = job.base;
      } catch (e) {
        const why = e instanceof OfferError ? e.message : `저장소를 준비하지 못했어요: ${gitText(e)}`;
        return job.stop ? undefined : await this.report(job, 'fail', { reason: why.slice(0, 1000) });
      }
      if (job.stop) return await this.finish(job, undefined);
      this.d.log(`${head}: ${note}`);
      if ((await this.post(job, 'progress', { note: `시작했어요. ${note}` })) === 'gone') return;
      // 시작을 알리는 사이 취소·종료가 왔으면 Claude를 켜지 않고 마무리한다.
      if (job.stop) return await this.finish(job, undefined);
      this.schedulePush(job);
      job.timers.push(this.d.setTimeout(() => this.halt(job, 'timeout'), this.d.limitMs ?? JOB_LIMIT_MS));
      const { dir } = job;
      await this.finish(
        job,
        await this.d.agent({ dir, offer, model: this.d.model, signal: job.abort.signal }),
      );
    } finally {
      // 취소·재배정 때에도 진행 중이던 git 명령이 끝나야 같은 작업 폴더를 다시 쓸 수 있다.
      await job.queue;
      if (job.keep && job.dir) {
        // 같은 작업을 다시 받으면 준비가 jobs/<id>를 지우므로 따로 옮겨 남긴다.
        const kept = await this.d.workspace.keep(job.dir).catch(() => undefined);
        // 옮기지 못하면 그 자리에 둔다. 같은 작업을 다시 받으면 준비가 지우지 않고 먼저 옮긴다(못 옮기면 시작하지 않는다).
        this.d.log(
          kept
            ? `${head}: 올리지 못한 변경이 있어 ${kept}에 남겨 둬요.`
            : `${head}: 올리지 못한 변경이 있어 ${job.dir}에 그대로 남겨 둬요(보관 폴더로 옮기지 못함).`,
        );
      } else if (job.dir) await this.d.workspace.remove(job.dir).catch(() => {});
    }
  }

  /** Claude가 끝났거나 멈춘 뒤 마무리 */
  private async finish(job: Running, result: AgentResult | undefined): Promise<void> {
    const { offer } = job;
    const head = `작업 #${offer.id}`;
    if (this.stopped(job)) return this.d.log(`${head}: 변경을 올리지 않고 정리해요.`);
    if (job.stop === 'shutdown') return this.parked(job, await this.save(job, wip(offer.id)));
    const ok = result?.ok === true && !job.stop;
    job.final = true;
    // 마지막 저장은 서버가 잠깐 재시작 중이어도 끝낸 작업을 잃지 않게 확인을 결과 보내기처럼 기다리며 다시 묻는다.
    const sha = await this.save(job, ok ? `작업 #${offer.id}: ${offer.title}` : wip(offer.id), true);
    if (this.stopped(job)) return this.d.log(`${head}: 넘어간 작업이라 결과를 보내지 않아요.`);
    // 마지막 저장 사이 프로그램을 끄기 시작했으면 결과를 보내지 않는다(실패로 알리면 다른 컴퓨터가 이어받지 못한다).
    // 올린 진행분은 진행으로 알리고, 올리지 못했으면 폴더를 남긴다.
    if (this.closing) return this.parked(job, sha);
    // 올리지 못한 변경이 있으면 폴더를 남긴다(서버 확인·push 실패).
    if (!sha) job.keep = true;
    const work = !!sha && this.hasWork(job, sha);
    if (!ok) {
      const limitMin = Math.round((this.d.limitMs ?? JOB_LIMIT_MS) / 60_000);
      const why =
        job.stop === 'timeout'
          ? `시간 상한(${limitMin}분)을 넘겨 멈췄어요.`
          : result?.ok
            ? ''
            : result?.error?.trim();
      const tail = work ? ` 진행분은 ${offer.branch} 브랜치에 올렸어요.` : '';
      return this.report(job, 'fail', {
        reason: `${why || '알 수 없는 이유로 멈췄어요.'}${tail}`.slice(0, 1000),
      });
    }
    if (!sha)
      return this.report(job, 'fail', {
        reason:
          job.unsaved === 'check'
            ? '서버에 이 작업이 아직 내 것인지 확인하지 못해 결과를 올리지 않았어요. 결과는 이 컴퓨터의 작업 폴더에 남겨 두었어요.'
            : '결과를 저장소에 올리지 못했어요(push 실패).',
      });
    const summary = clip(result.text.trim() || '작업을 끝냈어요(요약 없음).', SUMMARY_MAX);
    // 바뀐 파일이 없으면 빈 브랜치를 올리지도, PR을 만들지도 않는다.
    if (!work)
      return this.report(job, 'done', {
        summary: clip(`${summary}\n(바뀐 파일이 없어 PR은 만들지 않았어요.)`, SUMMARY_MAX),
      });
    // 이어받은 브랜치를 그대로 쓰면 push 전 확인을 거치지 않는다. PR도 현재 시도일 때만 만든다.
    const mine = await this.retrying(job, () => this.post(job, 'progress'));
    if (this.stopped(job)) return;
    if (this.closing) return this.parked(job, sha);
    const prUrl =
      mine === 'ok' && job.dir
        ? await this.d.workspace.openPr(job.dir, offer, summary, this.d.log, job.abort.signal)
        : undefined;
    await this.report(job, 'done', prUrl ? { summary, prUrl } : { summary });
  }

  /** 종료로 멈춘 작업의 마무리: 올린 진행분은 진행으로 알리고(서버가 다른 작업자에게 넘긴다), 올리지 못했으면 폴더를 남긴다. */
  private async parked(job: Running, sha: string | undefined): Promise<void> {
    const head = `작업 #${job.offer.id}`;
    if (sha && this.hasWork(job, sha))
      await this.post(job, 'progress', { note: '작업자를 꺼서 멈췄어요. 다른 컴퓨터가 이어받아요.', sha });
    else if (!sha) job.keep = !this.stopped(job);
    this.d.log(
      `${head}: 종료 전 변경을 ${sha ? (this.hasWork(job, sha) ? `올렸어요(${sha.slice(0, 7)})` : '올릴 것이 없었어요') : '올리지 못했어요'}.`,
    );
  }

  /** 이 sha가 올린 작업인가(새로 만든 브랜치의 준비 직후 커밋, 곧 기본 브랜치 커밋이 아니다) */
  private hasWork(job: Running, sha: string): boolean {
    return !(job.fresh && sha === job.base);
  }

  /**
   * 바뀐 것을 커밋하고, 아직 올리지 않은 커밋이 있으면 push한다. 지금 HEAD sha(올리지 못했으면 undefined).
   * push 바로 전에 이 작업이 아직 내 것인지 서버에 묻는다(빈 progress). 서버가 내 것이라고 답할 때만 올린다
   * (연결이 끊긴 사이 다른 작업자에게 넘어갔을 수 있어, 확인하지 못하면 한 번 더 묻고 그래도 안 되면 올리지 않는다).
   * patient면(마지막 저장) 결과 보내기와 같은 간격으로 기다리며 더 묻는다. 올리지 못하면 까닭을 job.unsaved에 남긴다.
   */
  private save(job: Running, message: string, patient = false): Promise<string | undefined> {
    const step = job.queue.then(async () => {
      const { dir } = job;
      if (!dir || this.stopped(job) || job.ended) return undefined;
      try {
        await this.d.workspace.commit(dir, message);
        const sha = await this.d.workspace.head(dir);
        if (sha === job.pushed) return sha;
        const ask = () => this.post(job, 'progress', {});
        let mine = await ask();
        if (mine === 'error') mine = patient ? await this.retrying(job, ask) : await ask();
        if (mine !== 'ok') {
          job.unsaved = 'check';
          return undefined;
        }
        // 확인 응답을 기다리는 사이 취소·넘어감 이벤트가 왔으면 올리지 않는다.
        if (this.stopped(job)) return undefined;
        await this.d.workspace.push(dir, job.offer.branch);
        job.pushed = sha;
        job.unsaved = undefined;
        return sha;
      } catch (e) {
        this.d.log(`작업 #${job.offer.id}: 커밋·push 실패: ${gitText(e)}`);
        job.unsaved = 'push';
        return undefined;
      }
    });
    job.queue = step;
    return step;
  }

  /** pushMs마다 바뀐 것이 있으면 임시 커밋·push하고 진행으로 알린다. */
  private schedulePush(job: Running): void {
    const tick = async () => {
      if (job.final) return;
      const before = job.pushed;
      const sha = await this.save(job, wip(job.offer.id));
      if (sha && sha !== before && !job.stop)
        await this.post(job, 'progress', { note: '임시 커밋을 올렸어요.', sha });
      // 진행 알림을 기다리는 사이 작업이 끝나 타이머가 정리됐을 수 있다(정상 완료는 stop이 비어 있다).
      if (!job.stop && !job.ended && !job.final)
        job.timers.push(this.d.setTimeout(() => void tick(), this.d.pushMs));
    };
    job.timers.push(this.d.setTimeout(() => void tick(), this.d.pushMs));
  }

  /** Claude 실행을 끊는다. 마무리는 run이 이유에 따라 한다. 넘어감·취소는 종료·시간 상한보다 앞선다. */
  private halt(job: Running, reason: StopReason): void {
    // 결과 보내기를 기다리는 중이면 깨운다(종료·취소면 더 보내지 않는다).
    job.wake?.();
    if (this.stopped(job) || (job.stop && reason !== 'gone' && reason !== 'cancel')) return;
    job.stop = reason;
    job.abort.abort();
  }

  private stopped(job: Running): boolean {
    return job.stop === 'gone' || job.stop === 'cancel';
  }

  /**
   * done·fail은 서버가 받을 때까지 보낸다(서버는 하트비트가 살아 있는 작업자의 실행 중 작업을 회수하지 않아, 결과를 잊으면 작업이 진행 중으로 남는다).
   * 재시도를 다 쓰면 결과를 들고 같은 간격으로 계속 보낸다. 서버가 이미 받았으면 409(넘어감·끝남)로 끝난다. 끄거나 취소되면 멈춘다.
   */
  private async report(job: Running, action: 'done' | 'fail', body: Record<string, unknown>): Promise<void> {
    // 마지막 push는 주기 진행 보고보다 늦을 수 있다. 결과와 함께 원격에 올린 마지막 커밋을 알린다.
    const sha = job.pushed && this.hasWork(job, job.pushed) ? job.pushed : undefined;
    const plain =
      action === 'done'
        ? { summary: '작업을 끝냈어요(작업자가 보낸 요약을 서버가 받지 않았어요).' }
        : { reason: '작업이 실패했어요(작업자가 보낸 실패 사유를 서버가 받지 않았어요).' };
    let send = () => this.post(job, action, { ...body, sha });
    let swapped = false;
    let r = await this.retrying(job, send);
    // 서버가 받을 때까지(또는 종료·취소까지) 작업을 놓지 않는다. 놓으면 서버는 작업자가 켜져 있는 동안 그 작업을 회수하지 않는다.
    while (r !== 'ok' && r !== 'gone' && !this.closing && !this.stopped(job)) {
      // 본문을 받지 않으면(입력 검증 오류) 언제 처음 거절되든 같은 본문을 되풀이하지 않고, 받을 수 있는 짧은 결과로 한 번 바꾼다.
      if (r === 'invalid' && !swapped) {
        swapped = true;
        send = () => this.post(job, action, { ...plain, sha });
        r = await this.retrying(job, send);
        continue;
      }
      this.d.log(
        r === 'invalid'
          ? `작업 #${job.offer.id}: 짧은 결과(${action})도 서버가 받지 않아 간격을 두고 다시 보내요.`
          : `작업 #${job.offer.id}: 결과(${action})를 아직 보내지 못해 계속 보내요.`,
      );
      r = await this.retrying(job, send, true);
    }
    if (r === 'ok')
      this.d.log(`작업 #${job.offer.id}: ${action === 'done' ? '끝냈어요' : '실패로 알렸어요'}.`);
    else if (r === 'error' || r === 'invalid')
      this.d.log(`작업 #${job.offer.id}: 결과(${action})를 보내지 못하고 멈췄어요.`);
  }

  /**
   * 서버 오류면 REPORT_RETRY_MS 간격으로 다시 보낸다. ok·gone이거나 종료·취소면 멈추고 마지막 결과를 준다.
   * waitFirst면 처음 보내기 전에도 마지막 간격만큼 기다린다(재시도를 다 쓴 뒤 이어서 보낼 때).
   */
  private async retrying(
    job: Running,
    send: () => Promise<PostResult>,
    waitFirst = false,
  ): Promise<PostResult> {
    if (waitFirst) {
      await this.pause(job, REPORT_RETRY_MS.at(-1) ?? 60_000);
      if (this.closing || this.stopped(job)) return 'error';
    }
    let r = await send();
    for (const wait of REPORT_RETRY_MS) {
      if (r !== 'error' || this.closing || this.stopped(job)) return r;
      await this.pause(job, wait);
      if (this.closing || this.stopped(job)) return r;
      r = await send();
    }
    return r;
  }

  /** 기다린다. 기다리는 동안 종료·취소가 오면 바로 깬다. */
  private async pause(job: Running, ms: number): Promise<void> {
    await new Promise<void>((resolve) => {
      job.wake = resolve;
      job.timers.push(this.d.setTimeout(resolve, ms));
    });
    job.wake = undefined;
  }

  /** 작업 API. 409·404면 이 작업을 바로 멈춘다(넘어갔거나 끝남). 401(토큰 무효: 컴퓨터를 지웠거나 토큰을 바꿈)도 같다. */
  private async post(job: Running, action: string, body = {}): Promise<PostResult> {
    if (this.stopped(job)) return 'gone';
    const ctrl = new AbortController();
    const timer = this.d.setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
    const head = `작업 #${job.offer.id}: ${action}`;
    try {
      const res = await this.d.fetch(`${this.d.url}/v1/worker/jobs/${job.offer.id}/${action}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.d.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ ...body, attempt: job.offer.attempt }),
        signal: ctrl.signal,
      });
      const { code } = (await res.json().catch(() => ({}))) as { code?: string };
      if (res.ok) return 'ok';
      // 본문을 받지 않음: 같은 본문을 다시 보내도 같다(일시 오류가 아니다).
      if (res.status === 400 || res.status === 413 || res.status === 422) {
        this.d.log(`${head} 거절(HTTP ${res.status} ${code ?? ''}).`);
        return 'invalid';
      }
      if (res.status !== 401 && res.status !== 404 && res.status !== 409) {
        this.d.log(`${head} 실패(HTTP ${res.status} ${code ?? ''}).`);
        return 'error';
      }
      this.d.log(
        `${head} → ${res.status} ${code ?? ''}. ${res.status === 401 ? '작업자 토큰이 더는 맞지 않아' : '넘어갔거나 끝난 작업이라'} 멈춰요.`,
      );
      this.halt(job, 'gone');
      return 'gone';
    } catch (e) {
      this.d.log(`${head} 실패(${(e as Error).message}).`);
      return 'error';
    } finally {
      this.d.clearTimeout(timer);
    }
  }
}

function parseJson(data: string): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(data);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** job 이벤트 모양 검사. 저장소 주소·브랜치 검사는 준비할 때 한다(틀리면 fail로 알리려고). */
export function parseOffer(data: string): Offer | undefined {
  const o = parseJson(data) as Offer | undefined;
  const fields = [o?.repo?.name, o?.repo?.url, o?.repo?.rules, o?.branch, o?.title, o?.instruction];
  if (!o || !Number.isSafeInteger(o.id) || o.id <= 0 || typeof o.resume !== 'boolean') return undefined;
  if (!fields.every((f) => typeof f === 'string')) return undefined;
  const { id, repo, branch, title, instruction, resume, attempt = 1 } = o;
  if (!Number.isSafeInteger(attempt) || attempt <= 0) return undefined;
  const r = { name: repo.name, url: repo.url, rules: repo.rules };
  return { id, repo: r, branch, title, instruction, resume, attempt };
}

function clip(s: string, max: number): string {
  const cps = [...s];
  return cps.length <= max ? s : `${cps.slice(0, max - 1).join('')}…`;
}
