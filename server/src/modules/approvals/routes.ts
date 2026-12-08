import { AppError } from '../../core/errors.ts';
import { pageParams } from '../../infra/http/params.ts';
import { type Router, readJson } from '../../infra/http/router.ts';
import type { User } from '../accounts/service.ts';
import { APPROVAL_STATUSES, type ApprovalService, type ApprovalStatus } from './service.ts';

/** 승인 요청 목록·답하기 경로 */
export function registerApprovalRoutes(
  router: Router<User>,
  deps: { scope: (user: User) => { approvals: ApprovalService } },
) {
  const { scope } = deps;

  /** 봇이 도구를 쓰기 전에 받는 승인 요청. status로 거를 수 있다(pending, approved, denied, expired). */
  router.get('/v1/approvals', ({ url, user }) => {
    const status = url.searchParams.get('status');
    if (status !== null && !(APPROVAL_STATUSES as readonly string[]).includes(status))
      throw new AppError('invalid', 'bad_status', `status는 ${APPROVAL_STATUSES.join(', ')} 중 하나예요.`);
    return {
      approvals: scope(user).approvals.list({
        status: (status as ApprovalStatus | null) ?? undefined,
        limit: pageParams(url).limit,
      }),
    };
  });

  /** 승인 요청에 답한다. 기다리던 봇은 승인이면 도구를 쓰고, 거절이면 다른 방법을 찾는다. */
  router.post('/v1/approvals/:id', async ({ req, params, user }) => {
    const body = await readJson<{ decision?: unknown } | null>(req);
    const decision = body && typeof body === 'object' ? body.decision : undefined;
    if (decision !== 'approve' && decision !== 'deny')
      throw new AppError('invalid', 'bad_decision', "decision은 'approve' 또는 'deny'예요.");
    const approval = scope(user).approvals.decide(Number(params.id), decision === 'approve');
    if (!approval) throw new AppError('not_found', 'not_found', '없는 승인 요청이에요.');
    return { approval };
  });
}
