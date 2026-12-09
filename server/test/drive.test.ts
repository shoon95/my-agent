import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DRIVE_API, DRIVE_SCOPE, DRIVE_UPLOAD_API, type GoogleDeps } from '../src/adapters/google/api.ts';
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
/** 드라이브 전체 범위를 허락받은 연결(바꾸기·지우기를 쓸 수 있다) */
const full: GoogleDeps = { ...deps, scopes: ['openid', DRIVE_SCOPE] };
type Handler = ReturnType<typeof driveTools>[number]['handler'];
async function tool(name: string, args: Record<string, unknown>, d = deps) {
  const h = driveTools(d).find((t) => t.name === `drive_${name}`)?.handler as Handler;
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
  // 폴더를 골라 올리다 거절되면(drive.file로 쓸 수 없는 폴더) 다시 로그인 대신 폴더 없이 만들라고 안내한다.
  const up = (folderId?: string) =>
    tool('upload', { name: '메모', content: '본문', ...(folderId ? { folderId } : {}) });
  answer = () => new Response(null, { status: 403 });
  assert.match((await up('folder_1')).text, /그 폴더에 파일을 넣을 권한이 없어요.*folderId 없이/);
  assert.match((await up()).text, /다시 로그인하고 드라이브 권한을 허용/);
  answer = () => new Response(null, { status: 404 });
  assert.match((await up('folder_1')).text, /그 폴더를 찾지 못했거나/);
});

// --- 바꾸기·휴지통으로 옮기기
const TEXT_FILE = {
  id: 'f1',
  name: '메모.md',
  mimeType: 'text/markdown',
  trashed: false,
  webViewLink: 'https://drive.google.com/f1',
};
/** 첫 요청(GET 메타데이터)에는 meta, 그 뒤 요청에는 바뀐 파일을 답한다 */
const files = (meta: object, changed: object = {}) => {
  answer = (s) =>
    Response.json(s.method === 'GET' ? { ...TEXT_FILE, ...meta } : { ...TEXT_FILE, ...changed });
  sent.length = 0;
};
const EDIT_FIELDS = 'id,name,mimeType,trashed,webViewLink';

test('바꾸기: 내용은 upload 주소에 PATCH multipart(파일 종류 그대로), 이름만이면 JSON PATCH로 보낸다', async () => {
  files({}, { name: '새 메모.md' });
  const r = await tool(
    'update',
    { fileId: 'f1', fileName: '메모.md', content: '# 새 본문\n둘', newName: '새 메모.md' },
    full,
  );
  assert.equal(r.isError, undefined, r.text);
  const [get, put] = sent as [Sent, Sent];
  assert.equal(sent.length, 2);
  assert.deepEqual(
    [get.method, get.url.href],
    ['GET', `${DRIVE_API}/files/f1?fields=${encodeURIComponent(EDIT_FIELDS)}`],
  );
  assert.deepEqual(
    [put.method, `${put.url.origin}${put.url.pathname}`],
    ['PATCH', `${DRIVE_UPLOAD_API}/files/f1`],
  );
  assert.deepEqual(Object.fromEntries(put.url.searchParams), {
    uploadType: 'multipart',
    fields: EDIT_FIELDS,
  });
  const boundary = /^multipart\/related; boundary=(\S+)$/.exec(put.headers['content-type'] ?? '')?.[1] ?? '';
  const parts = put.body
    .split(`--${boundary}`)
    .slice(1, -1)
    .map((p) => p.slice(2, -2).split('\r\n\r\n'));
  assert.deepEqual(JSON.parse(parts[0]?.[1] ?? ''), { name: '새 메모.md' });
  assert.deepEqual(parts[1], ['Content-Type: text/markdown; charset=UTF-8', '# 새 본문\n둘']);
  assert.equal(
    r.text,
    "파일 '새 메모.md'(id: f1)의 내용과 이름을 바꿨어요(링크: https://drive.google.com/f1).",
  );

  // 내용만: 메타데이터는 빈 객체(이름을 바꾸지 않는다)
  files({ mimeType: 'text/plain' });
  await tool('update', { fileId: 'f1', content: '본문' }, full);
  const only = sent[1]?.body ?? '';
  assert.match(only, /\r\n\r\n\{\}\r\n/);
  assert.match(only, /Content-Type: text\/plain; charset=UTF-8\r\n\r\n본문\r\n/);

  // 이름만: Google 문서도 바꿀 수 있고 본문 없이 JSON으로 보낸다.
  files({ mimeType: DOC, name: '회의록' }, { name: '회의록 v2', mimeType: DOC });
  const renamed = await tool('update', { fileId: 'f1', fileName: '회의록', newName: '회의록 v2' }, full);
  assert.equal(renamed.isError, undefined, renamed.text);
  const patch = sent[1] as Sent;
  assert.deepEqual(
    [patch.method, patch.url.href],
    ['PATCH', `${DRIVE_API}/files/f1?fields=${encodeURIComponent(EDIT_FIELDS)}`],
  );
  assert.deepEqual(
    [patch.headers['content-type'], JSON.parse(patch.body)],
    ['application/json', { name: '회의록 v2' }],
  );
  assert.match(renamed.text, /^파일 '회의록 v2'\(id: f1\)의 이름을 바꿨어요/);
});

test('바꾸기: Google 형식·PDF·폴더 내용, 휴지통 파일, 이름이 다른 파일은 바꾸지 않는다', async () => {
  const cases: [object, Record<string, unknown>, RegExp][] = [
    [{ mimeType: DOC }, { content: 'x' }, /Google 문서·시트·프레젠테이션은 내용을 바꿀 수 없어요/],
    [{ mimeType: SHEET }, { content: 'a,b' }, /Google 문서·시트/],
    [{ mimeType: 'application/pdf' }, { content: 'x' }, /이 종류는 내용을 바꿀 수 없어요/],
    [{ mimeType: 'application/vnd.google-apps.folder' }, { content: 'x' }, /이 종류는 내용을 바꿀 수 없어요/],
    [{ trashed: true }, { newName: 'a' }, /이미 휴지통에 있어요/],
    [{ name: '급여표' }, { fileName: '메모.md', newName: 'a' }, /실제 이름이 fileName과 달라요/],
  ];
  for (const [meta, args, want] of cases) {
    files(meta);
    const r = await tool('update', { fileId: 'f1', ...args }, full);
    assert.equal(r.isError, true, JSON.stringify(meta));
    assert.match(r.text, want);
    assert.deepEqual(
      sent.map((s) => s.method),
      ['GET'],
      '메타데이터만 보고 바꾸지 않는다',
    );
  }
});

test('휴지통: 영구 삭제(DELETE) 없이 trashed: true로 PATCH하고, 30일 안에 되돌릴 수 있다고 알린다', async () => {
  files({}, { trashed: true });
  const r = await tool('delete', { fileId: 'f1', fileName: '메모.md' }, full);
  assert.equal(r.isError, undefined, r.text);
  assert.deepEqual(
    sent.map((s) => s.method),
    ['GET', 'PATCH'],
  );
  const patch = sent[1] as Sent;
  assert.equal(patch.url.href, `${DRIVE_API}/files/f1?fields=${encodeURIComponent(EDIT_FIELDS)}`);
  assert.deepEqual(
    [patch.headers['content-type'], JSON.parse(patch.body)],
    ['application/json', { trashed: true }],
  );
  assert.equal(
    r.text,
    "파일 '메모.md'(id: f1)을 휴지통으로 옮겼어요. 30일 안에 드라이브 휴지통에서 되돌릴 수 있어요.",
  );

  // 폴더는 안의 파일까지 옮겨지므로 막고, 이미 휴지통이거나 이름이 다르면 옮기지 않는다.
  for (const [meta, want] of [
    [{ mimeType: 'application/vnd.google-apps.folder' }, /폴더는 휴지통으로 옮기지 않아요/],
    [{ trashed: true }, /이미 휴지통에 있어요/],
    [{ name: '급여표' }, /실제 이름이 fileName과 달라요/],
  ] as [object, RegExp][]) {
    files(meta);
    const no = await tool('delete', { fileId: 'f1', fileName: '메모.md' }, full);
    assert.equal(no.isError, true);
    assert.match(no.text, want);
    assert.deepEqual(
      sent.map((s) => s.method),
      ['GET'],
    );
  }
});

test('바꾸기·지우기 범위: 전체 드라이브 범위가 없으면(예전 연결·모름) 드라이브를 부르지 않고 다시 연결하라고 안내한다', async () => {
  const old = {
    ...deps,
    scopes: [
      'openid',
      'https://www.googleapis.com/auth/drive.readonly',
      'https://www.googleapis.com/auth/drive.file',
    ],
  };
  files({});
  for (const d of [old, { ...deps, scopes: null }, deps])
    for (const [name, args] of [
      ['update', { fileId: 'f1', newName: 'a' }],
      ['delete', { fileId: 'f1' }],
    ] as const) {
      const r = await tool(name, args, d);
      assert.equal(r.isError, true);
      assert.match(r.text, /Google에 다시 로그인하고 드라이브 권한을 허용/);
    }
  assert.equal(sent.length, 0);
  // 예전 범위로도 찾기·읽기·올리기는 그대로 쓴다.
  answer = () => Response.json({ files: [] });
  assert.equal((await tool('search', { query: '메모' }, old)).isError, undefined);
});

test('바꾸기·지우기 입력 검사: 잘못된 id·이름, 빈 변경, 15,000자 넘는 내용은 드라이브를 부르지 않는다', async () => {
  const cases: [string, Record<string, unknown>, RegExp][] = [
    ['update', { fileId: '../files', newName: 'a' }, /fileId/],
    ['update', { fileId: 'a.b', newName: 'a' }, /fileId/],
    ['update', { fileId: 'f1' }, /content나 newName 중 하나/],
    ['update', { fileId: 'f1', content: 'x'.repeat(15_001) }, /content는 1~15,000자/],
    ['update', { fileId: 'f1', content: '' }, /content는 1~15,000자/],
    ['update', { fileId: 'f1', newName: '폴더/이름' }, /newName에 줄바꿈이나 \//],
    ['update', { fileId: 'f1', newName: '' }, /newName/],
    ['update', { fileId: 'f1', newName: 'a', fileName: '' }, /fileName/],
    ['delete', { fileId: "a' or 'b" }, /fileId/],
    ['delete', {}, /fileId/],
  ];
  sent.length = 0;
  for (const [name, args, want] of cases) {
    const r = await tool(name, args, full);
    assert.equal(r.isError, true, `${name} ${JSON.stringify(args)}`);
    assert.match(r.text, want);
  }
  assert.equal(sent.length, 0);
  // 승인 카드 상한(20,000자) 안에 들어간다: 최대 내용·이름을 담은 입력 JSON
  const biggest = {
    fileId: 'f'.repeat(200),
    fileName: '가'.repeat(300),
    content: '가'.repeat(15_000),
    newName: '나'.repeat(200),
  };
  assert.ok(JSON.stringify(biggest).length < 20_000);
});

test('바꾸기·지우기 오류: 403은 권한 안내(보기 권한만 있거나 남의 파일), 404는 파일을 찾지 못했다고 하고 Google 글은 옮기지 않는다', async () => {
  const leak = 'GOOGLE-SAYS-SECRET-DETAIL';
  const fail = (status: number, on: 'GET' | 'PATCH') => {
    answer = (s) =>
      s.method === on ? Response.json({ error: { message: leak } }, { status }) : Response.json(TEXT_FILE);
    sent.length = 0;
  };
  for (const on of ['GET', 'PATCH'] as const)
    for (const [name, args] of [
      ['update', { fileId: 'f1', content: '본문' }],
      ['update', { fileId: 'f1', newName: 'a' }],
      ['delete', { fileId: 'f1' }],
    ] as const) {
      fail(403, on);
      const r = await tool(name, args, full);
      assert.equal(r.isError, true);
      assert.match(
        r.text,
        /바꾸거나 휴지통으로 옮길 권한이 없어요\(보기 권한만 있거나 내 파일이 아닐 수 있어요\)/,
      );
      assert.ok(!r.text.includes(leak));
      fail(404, on);
      assert.match((await tool(name, args, full)).text, /파일\(또는 폴더\)을 찾지 못했어요/);
    }
});
