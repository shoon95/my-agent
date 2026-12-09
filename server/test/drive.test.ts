import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DRIVE_API, DRIVE_UPLOAD_API, type GoogleDeps } from '../src/adapters/google/api.ts';
import { DRIVE_NOTE, driveTools } from '../src/modules/connections/drive.ts';

// --- 바깥에 나가지 않는 흉내 드라이브. 받은 요청을 남기고 경로별 답을 돌려준다.
type Sent = { url: URL; method: string; headers: Record<string, string>; body: string };
const sent: Sent[] = [];
let answer: (s: Sent) => Response = () => Response.json({});
const deps: GoogleDeps = {
  token: async () => 'tok',
  fetch: async (url, init) => {
    const s = {
      url: new URL(url),
      method: init.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init.headers).entries()),
      body: String(init.body ?? ''),
    };
    sent.push(s);
    if (!url.startsWith(`${DRIVE_API}/`) && !url.startsWith(`${DRIVE_UPLOAD_API}/`))
      throw new Error(`바깥 주소: ${url}`);
    return answer(s);
  },
};
type Handler = ReturnType<typeof driveTools>[number]['handler'];
async function tool(name: string, args: Record<string, unknown>) {
  const h = driveTools(deps).find((t) => t.name === `drive_${name}`)?.handler as Handler;
  const r = await h(args as never, {});
  return { text: (r.content[0] as { text: string }).text, isError: r.isError };
}
const data = (text: string) => JSON.parse(text.split('\n').slice(1).join('\n'));
const DOC = 'application/vnd.google-apps.document';
const SHEET = 'application/vnd.google-apps.spreadsheet';

test('찾기: 서버가 q를 만들고 따옴표·역슬래시를 막아 조건을 끼워 넣지 못하며, 결과는 짧게 파일 안내와 함께 준다', async () => {
  answer = () =>
    Response.json({
      files: [
        {
          id: 'f1',
          name: '회의록',
          mimeType: DOC,
          modifiedTime: '2026-12-01T00:00:00.000Z',
          size: '10',
          webViewLink: 'https://docs.google.com/document/d/f1',
          owners: [{ displayName: 'Kim' }],
        },
        { id: 'f2', name: 'x'.repeat(500), mimeType: 'image/png' },
      ],
      nextPageToken: 'n',
    });
  sent.length = 0;
  const r = await tool('search', { query: " x' or name contains 'secret\\ ", type: 'doc', max: 5 });
  assert.equal(r.isError, undefined, r.text);
  const [s] = sent;
  assert.equal(`${s?.url.origin}${s?.url.pathname}`, `${DRIVE_API}/files`);
  assert.deepEqual(Object.fromEntries(s?.url.searchParams ?? []), {
    q:
      "(name contains 'x\\' or name contains \\'secret\\\\' or fullText contains 'x\\' or name contains \\'secret\\\\')" +
      ` and trashed = false and mimeType = '${DOC}'`,
    pageSize: '5',
    fields: 'files(id,name,mimeType,modifiedTime,size,webViewLink,owners(displayName)),nextPageToken',
  });
  // fullText 검색에 orderBy를 함께 보내면 Drive가 400으로 거절한다
  assert.equal(s?.url.searchParams.has('orderBy'), false);
  assert.equal(r.text.split('\n')[0], DRIVE_NOTE);
  const { files, more } = data(r.text);
  assert.equal(more, true);
  assert.deepEqual(files[0], {
    id: 'f1',
    name: '회의록',
    type: 'doc',
    modifiedTime: '2026-12-01T00:00:00.000Z',
    link: 'https://docs.google.com/document/d/f1',
    owner: 'Kim',
  });
  assert.deepEqual([files[1].name.length, files[1].type, files[1].link], [300, 'image/png', null]);

  // 종류 any면 종류 조건이 없고, 기본 개수는 10이다.
  const types = { sheet: SHEET, pdf: 'application/pdf', folder: 'application/vnd.google-apps.folder' };
  for (const [type, mime] of Object.entries(types)) {
    await tool('search', { query: 'a', type });
    assert.ok(sent.at(-1)?.url.searchParams.get('q')?.endsWith(` and mimeType = '${mime}'`), type);
  }
  await tool('search', { query: 'a' });
  const last = sent.at(-1)?.url.searchParams;
  assert.deepEqual(
    [last?.get('q'), last?.get('pageSize')],
    ["(name contains 'a' or fullText contains 'a') and trashed = false", '10'],
  );
});

test('읽기: 문서는 글로, 시트는 CSV로 내보내고 작은 글 파일은 그대로 받으며 긴 내용은 자른다', async () => {
  const read = async (meta: object, content: string) => {
    answer = (s) =>
      s.url.searchParams.has('fields') ? Response.json({ id: 'f1', ...meta }) : new Response(content);
    sent.length = 0;
    const r = await tool('read', { fileId: 'f1' });
    assert.equal(r.isError, undefined, r.text);
    assert.equal(r.text.split('\n')[0], DRIVE_NOTE);
    assert.deepEqual(
      [sent[0]?.url.pathname, sent[0]?.url.searchParams.get('fields')],
      ['/drive/v3/files/f1', 'id,name,mimeType,size,modifiedTime,webViewLink'],
    );
    return { out: data(r.text), get: sent[1] };
  };
  const doc = await read({ name: '회의록', mimeType: DOC }, '안녕하세요\n본문');
  assert.equal(doc.get?.url.href, `${DRIVE_API}/files/f1/export?mimeType=text%2Fplain`);
  assert.equal(doc.get?.headers.accept, '*/*');
  assert.deepEqual([doc.out.name, doc.out.type, doc.out.content], ['회의록', 'doc', '안녕하세요\n본문']);

  const sheet = await read({ mimeType: SHEET }, 'a,b\n1,2');
  assert.equal(sheet.get?.url.href, `${DRIVE_API}/files/f1/export?mimeType=text%2Fcsv`);
  assert.equal(sheet.out.content, 'a,b\n1,2');

  const slide = await read({ mimeType: 'application/vnd.google-apps.presentation' }, '슬라이드');
  assert.equal(slide.get?.url.search, '?mimeType=text%2Fplain');

  for (const mimeType of ['text/plain', 'application/json', 'text/markdown']) {
    const plain = await read({ mimeType, size: '20' }, '{"글":1}');
    assert.equal(plain.get?.url.href, `${DRIVE_API}/files/f1?alt=media`);
    assert.equal(plain.out.content, '{"글":1}');
  }

  const long = await read({ mimeType: DOC }, '가'.repeat(20_500));
  assert.match(long.out.content, /^가{20000}\n…\(내용이 길어 20,000자에서 잘랐어요\)$/);
});

test('읽기: PDF·이미지·폴더·큰 글 파일은 내용을 받지 않고 정보와 안내만 준다', async () => {
  const cases: [object, RegExp][] = [
    [{ mimeType: 'application/pdf', size: '100' }, /이 종류는 내용을 읽을 수 없어요/],
    [{ mimeType: 'image/png', size: '100' }, /이 종류는/],
    [{ mimeType: 'application/vnd.google-apps.folder' }, /이 종류는/],
    [{ mimeType: 'text/plain', size: '1000001' }, /1MB/],
    [{ mimeType: 'text/plain' }, /1MB/],
  ];
  for (const [meta, want] of cases) {
    answer = () =>
      Response.json({ id: 'f1', name: '보고서', webViewLink: 'https://drive.google.com/x', ...meta });
    sent.length = 0;
    const r = await tool('read', { fileId: 'f1' });
    assert.equal(r.isError, undefined, r.text);
    assert.equal(sent.length, 1, '메타데이터만 받는다');
    const out = data(r.text);
    assert.equal(out.content, null);
    assert.match(out.note, want);
    assert.deepEqual([out.name, out.link], ['보고서', 'https://drive.google.com/x']);
  }
});

test('올리기: multipart(JSON 메타데이터 + 내용) 새 파일만 만들고, asGoogleDoc이면 Google 형식으로 바꾼다', async () => {
  answer = () =>
    Response.json({
      id: 'n1',
      name: '메모',
      mimeType: DOC,
      webViewLink: 'https://docs.google.com/document/d/n1',
    });
  const upload = async (args: Record<string, unknown>) => {
    sent.length = 0;
    const r = await tool('upload', { name: '메모', content: '# 제목\n본문', ...args });
    assert.equal(r.isError, undefined, r.text);
    const s = sent[0] as Sent;
    const boundary = /^multipart\/related; boundary=(\S+)$/.exec(s.headers['content-type'] ?? '')?.[1] ?? '';
    assert.ok(boundary);
    const parts = s.body.split(`--${boundary}`);
    assert.deepEqual([parts[0], parts.at(-1)], ['', '--']);
    const [meta, content] = parts.slice(1, -1).map((p) => p.slice(2, -2).split('\r\n\r\n'));
    return { s, r, meta: meta as string[], content: content as string[] };
  };

  const md = await upload({ format: 'markdown', asGoogleDoc: true, folderId: 'folder_1' });
  assert.deepEqual(
    [md.s.method, `${md.s.url.origin}${md.s.url.pathname}`],
    ['POST', `${DRIVE_UPLOAD_API}/files`],
  );
  assert.deepEqual(Object.fromEntries(md.s.url.searchParams), {
    uploadType: 'multipart',
    fields: 'id,name,mimeType,webViewLink',
  });
  assert.equal(md.meta[0], 'Content-Type: application/json; charset=UTF-8');
  assert.deepEqual(JSON.parse(md.meta[1] ?? ''), { name: '메모', mimeType: DOC, parents: ['folder_1'] });
  assert.deepEqual(md.content, ['Content-Type: text/markdown; charset=UTF-8', '# 제목\n본문']);
  assert.equal(
    md.r.text,
    '파일을 만들었어요(이름: 메모, 종류: doc, id: n1, 링크: https://docs.google.com/document/d/n1).',
  );

  const csv = await upload({ format: 'csv', asGoogleDoc: true });
  assert.deepEqual(JSON.parse(csv.meta[1] ?? ''), { name: '메모', mimeType: SHEET });
  assert.equal(csv.content[0], 'Content-Type: text/csv; charset=UTF-8');

  const plain = await upload({});
  assert.deepEqual(JSON.parse(plain.meta[1] ?? ''), { name: '메모' });
  assert.equal(plain.content[0], 'Content-Type: text/plain; charset=UTF-8');
});

test('입력 검사: 잘못된 id·이름·종류·개수·내용은 드라이브를 부르지 않고 한국어 오류로 돌려준다', async () => {
  const ok = { name: '메모', content: '본문' };
  const cases: [string, Record<string, unknown>, RegExp][] = [
    ['search', { query: '' }, /query/],
    ['search', { query: 'x'.repeat(201) }, /query/],
    ['search', { query: 'x', max: 21 }, /max/],
    ['search', { query: 'x', max: 0 }, /max/],
    ['search', { query: 'x', type: 'video' }, /type/],
    ['read', { fileId: '../files' }, /fileId/],
    ['read', { fileId: "a' or 'b" }, /fileId/],
    ['upload', { ...ok, name: '' }, /name/],
    ['upload', { ...ok, name: '폴더/메모' }, /줄바꿈이나 \//],
    ['upload', { ...ok, name: '메모\n둘' }, /줄바꿈/],
    ['upload', { ...ok, content: '' }, /content/],
    ['upload', { ...ok, content: 'x'.repeat(15_001) }, /content는 1~15,000자/],
    ['upload', { ...ok, format: 'html' }, /format/],
    ['upload', { ...ok, folderId: 'a/b' }, /folderId/],
    ['update', { fileId: '../x', content: '본문' }, /fileId/],
    ['update', { fileId: 'f1', content: '' }, /content/],
    ['update', { fileId: 'f1', content: 'x'.repeat(15_001) }, /content는 1~15,000자/],
    ['update', { fileId: 'f1', content: '본문', format: 'html' }, /format/],
    ['update', { fileId: 'f1', content: '본문' }, /modifiedTime/],
    ['trash', { fileId: "a' or 'b" }, /fileId/],
  ];
  sent.length = 0;
  for (const [name, args, want] of cases) {
    const r = await tool(name, args);
    assert.equal(r.isError, true, `${name} ${JSON.stringify(args)}`);
    assert.match(r.text, want);
  }
  assert.equal(sent.length, 0);
});

test('드라이브 오류: 403이면 다시 로그인해 드라이브 권한을 허락하라고 안내하고 Google 글은 옮기지 않는다', async () => {
  const leak = 'GOOGLE-SAYS-SECRET-DETAIL';
  answer = () => Response.json({ error: { message: leak } }, { status: 403 });
  const r = await tool('search', { query: '보고서' });
  assert.equal(r.isError, true);
  assert.match(r.text, /다시 로그인하고 드라이브 권한을 허용/);
  assert.ok(!r.text.includes(leak));
  answer = () => new Response(null, { status: 404 });
  assert.match((await tool('read', { fileId: 'f1' })).text, /파일\(또는 폴더\)을 찾지 못했어요/);
  // 폴더를 골라 올리다 거절되면(보기 권한만 있는 폴더) 다시 로그인 대신 폴더 없이 만들라고 안내한다.
  const up = (folderId?: string) =>
    tool('upload', { name: '메모', content: '본문', ...(folderId ? { folderId } : {}) });
  answer = () => new Response(null, { status: 403 });
  assert.match((await up('folder_1')).text, /그 폴더에 파일을 넣을 권한이 없어요.*folderId 없이/);
  assert.match((await up()).text, /다시 로그인하고 드라이브 권한을 허용/);
  answer = () => new Response(null, { status: 404 });
  assert.match((await up('folder_1')).text, /그 폴더를 찾지 못했어요/);
});

test('고치기: 파일 종류를 먼저 보고 문서·글 파일만 전체 내용을 바꾼다. 휴지통은 trashed만 바꾼다(영구 삭제 아님)', async () => {
  let mime = DOC;
  let current = '지금 회의록';
  const T = '2026-12-09T01:00:00.000Z';
  let modified = T;
  /** 있으면 쓰기 직전 다시 볼 때의 수정 시각(내용을 받는 사이 바뀐 경우) */
  let later: string | undefined;
  answer = (s) =>
    s.method !== 'GET'
      ? Response.json({ id: 'f1', name: '회의록', mimeType: mime, trashed: true })
      : s.url.pathname.endsWith('/export') || s.url.searchParams.get('alt') === 'media'
        ? new Response(current)
        : Response.json({
            id: 'f1',
            name: '회의록',
            mimeType: mime,
            size: String(new TextEncoder().encode(current).length),
            modifiedTime:
              s.url.searchParams.get('fields') === 'modifiedTime' ? (later ?? modified) : modified,
            webViewLink: 'https://docs.google.com/document/d/f1',
          });
  sent.length = 0;
  const r = await tool('update', {
    fileId: 'f1',
    modifiedTime: T,
    content: '고친 회의록\n둘째 줄',
    format: 'markdown',
  });
  assert.equal(r.isError, undefined, r.text);
  assert.match(r.text, /내용을 바꿨어요.*버전 기록/);
  const [meta, now, , up] = sent;
  assert.equal(meta?.method, 'GET');
  assert.equal(now?.url.pathname, '/drive/v3/files/f1/export', '지금 내용 길이를 먼저 본다');
  assert.equal(up?.method, 'PATCH');
  assert.equal(`${up?.url.origin}${up?.url.pathname}`, `${DRIVE_UPLOAD_API}/files/f1`);
  assert.equal(up?.url.searchParams.get('uploadType'), 'multipart');
  assert.match(up?.headers['content-type'] ?? '', /^multipart\/related; boundary=/);
  assert.ok(up?.body.includes('Content-Type: text/markdown'));
  assert.ok(up?.body.includes('고친 회의록\n둘째 줄'));

  // 스프레드시트(통째로 바꾸면 다른 탭·수식이 사라진다)·프레젠테이션·폴더·PDF는 글로 바꾸지 않는다(종류만 보고 바꾸기 요청은 보내지 않는다).
  for (const m of [
    SHEET,
    'application/vnd.google-apps.presentation',
    'application/vnd.google-apps.folder',
    'application/pdf',
  ]) {
    mime = m;
    sent.length = 0;
    const no = await tool('update', { fileId: 'f1', modifiedTime: T, content: '본문' });
    assert.equal(no.isError, true, m);
    assert.match(
      no.text,
      m === SHEET ? /다른 탭과 수식이 사라져.*drive_upload/ : /글로 내용을 바꿀 수 없어요/,
    );
    assert.deepEqual(
      sent.map((x) => x.method),
      ['GET'],
      m,
    );
  }
  mime = 'text/plain';
  assert.equal((await tool('update', { fileId: 'f1', modifiedTime: T, content: '본문' })).isError, undefined);

  // 지금 내용이 15,000자를 넘으면(봇이 다 다시 쓸 수 없다) 바꾸기 요청을 보내지 않는다. 1MB 넘는 글 파일도 같다.
  for (const m of [DOC, 'text/plain']) {
    mime = m;
    current = 'x'.repeat(15_001);
    sent.length = 0;
    const no = await tool('update', { fileId: 'f1', modifiedTime: T, content: '짧게' });
    assert.equal(no.isError, true, m);
    assert.match(no.text, /뒷부분이 사라져.*drive_upload/);
    assert.ok(!sent.some((x) => x.method === 'PATCH'), m);
  }
  current = 'x'.repeat(1_000_001);
  sent.length = 0;
  assert.match(
    (await tool('update', { fileId: 'f1', modifiedTime: T, content: '짧게' })).text,
    /뒷부분이 사라져/,
  );
  assert.deepEqual(
    sent.map((x) => x.method),
    ['GET'],
    '큰 글 파일은 내용을 받지도 않는다',
  );
  current = '지금 회의록';

  // 읽은 뒤(승인을 기다리는 사이 등) 다른 사람이 고쳤으면 덮어쓰지 않는다.
  mime = DOC;
  modified = '2026-12-09T01:05:00.000Z';
  sent.length = 0;
  const moved = await tool('update', { fileId: 'f1', modifiedTime: T, content: '고친 내용' });
  assert.equal(moved.isError, true);
  assert.match(moved.text, /읽은 뒤 파일이 바뀌었어요.*drive_read/);
  assert.deepEqual(
    sent.map((x) => x.method),
    ['GET'],
  );
  modified = T;

  // 내용을 받는 사이 바뀌면 쓰기 직전 다시 보고 멈춘다.
  later = '2026-12-09T01:00:01.000Z';
  sent.length = 0;
  const raced = await tool('update', { fileId: 'f1', modifiedTime: T, content: '고친 내용' });
  assert.match(raced.text, /방금 파일이 바뀌었어요/);
  assert.ok(!sent.some((x) => x.method === 'PATCH'));
  later = undefined;

  sent.length = 0;
  const t = await tool('trash', { fileId: 'f1' });
  assert.equal(t.isError, undefined, t.text);
  assert.match(t.text, /휴지통으로 옮겼어요.*30일/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.method, 'PATCH');
  assert.equal(`${sent[0]?.url.origin}${sent[0]?.url.pathname}`, `${DRIVE_API}/files/f1`);
  assert.deepEqual(JSON.parse(sent[0]?.body ?? '{}'), { trashed: true });
  assert.ok(!sent.some((x) => x.method === 'DELETE'), '영구 삭제는 하지 않는다');

  // 보기 권한만 있는 파일: 바꿀 권한이 없다고 안내한다.
  answer = () => new Response(null, { status: 403 });
  assert.match((await tool('trash', { fileId: 'f1' })).text, /바꿀 권한이 없어요/);
});
