import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { AppError, type ErrorKind } from '../src/core/errors.ts';
import { Router, STATUS_OF } from '../src/infra/http/router.ts';

test('규칙 오류(AppError)는 종류마다 정한 상태 코드와 같은 본문 모양으로 응답한다', async () => {
  const router = new Router(() => null);
  for (const kind of Object.keys(STATUS_OF) as ErrorKind[]) {
    router.publicGet(`/${kind}`, () => {
      throw new AppError(kind, `code_${kind}`, `메시지 ${kind}`);
    });
  }
  const server = createServer(router.handle);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const got: Record<string, [number, unknown]> = {};
    for (const kind of Object.keys(STATUS_OF)) {
      const res = await fetch(`${base}/${kind}`);
      got[kind] = [res.status, await res.json()];
    }
    assert.deepEqual(got, {
      invalid: [400, { error: { code: 'code_invalid', message: '메시지 invalid' } }],
      unauthorized: [401, { error: { code: 'code_unauthorized', message: '메시지 unauthorized' } }],
      forbidden: [403, { error: { code: 'code_forbidden', message: '메시지 forbidden' } }],
      not_found: [404, { error: { code: 'code_not_found', message: '메시지 not_found' } }],
      conflict: [409, { error: { code: 'code_conflict', message: '메시지 conflict' } }],
      too_many: [429, { error: { code: 'code_too_many', message: '메시지 too_many' } }],
      unavailable: [503, { error: { code: 'code_unavailable', message: '메시지 unavailable' } }],
    });
  } finally {
    server.close();
  }
});
