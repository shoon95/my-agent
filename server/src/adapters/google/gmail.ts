import { AppError } from '../../core/errors.ts';

/**
 * Gmail 메일 만들기(RFC 5322)와 읽기(Gmail API의 payload 풀기). 네트워크는 부르지 않는다.
 * 보내는 메일은 글자만(text/plain, UTF-8, base64)이고 From은 Gmail이 로그인한 계정으로 채운다.
 */

export type Mail = {
  to: string[];
  cc?: string[];
  subject: string;
  body: string;
  /** 답장이면 원래 메일의 Message-ID와 References(오래된 것부터) */
  inReplyTo?: string;
  references?: string[];
};

/** Gmail API가 주는 메일 부분(payload) */
export type Part = {
  mimeType?: string;
  filename?: string;
  headers?: { name?: string; value?: string }[];
  body?: { data?: string };
  parts?: Part[];
};

const CRLF = '\r\n';

/** 머리 값에 줄바꿈이 있으면 다른 머리를 끼워 넣을 수 있어 막는다(모듈에서 먼저 검사하고, 여기서 한 번 더 막는다). */
function safe(name: string, value: string): string {
  if (/[\r\n]/.test(value))
    throw new AppError('invalid', 'bad_mail_header', `${name}에 줄바꿈을 넣을 수 없어요.`);
  return value;
}

/** ASCII가 아니면 RFC 2047 B 인코딩. 한 조각(encoded-word)이 75자를 넘지 않게 글자 단위로 나눠 접는다. */
export function encodeWord(text: string): string {
  if (/^[\x20-\x7E]*$/.test(text)) return text;
  const words: string[] = [];
  let chunk = '';
  for (const ch of text) {
    if (Buffer.byteLength(chunk + ch) > 45) {
      words.push(chunk);
      chunk = '';
    }
    chunk += ch;
  }
  words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString('base64')}?=`).join(`${CRLF} `);
}

/** 받는 사람 목록. 줄이 너무 길어지지 않게 주소마다 접는다. */
const list = (name: string, emails: string[]) => emails.map((e) => safe(name, e)).join(`,${CRLF} `);

/** 보낼 메일 원문(RFC 5322). 본문은 줄 끝을 CRLF로 맞춘 뒤 base64로 76자마다 나눈다. */
export function mailText(m: Mail): string {
  const refs = (m.references ?? []).map((r) => safe('References', r));
  const head = [
    `To: ${list('To', m.to)}`,
    ...(m.cc?.length ? [`Cc: ${list('Cc', m.cc)}`] : []),
    `Subject: ${encodeWord(safe('Subject', m.subject))}`,
    ...(m.inReplyTo ? [`In-Reply-To: ${safe('In-Reply-To', m.inReplyTo)}`] : []),
    ...(refs.length ? [`References: ${refs.join(`${CRLF} `)}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
  ];
  const body = Buffer.from(m.body.replace(/\r\n|\r|\n/g, CRLF)).toString('base64');
  return [...head, '', ...(body.match(/.{1,76}/g) ?? [])].join(CRLF);
}

/** Gmail API에 넣을 raw(base64url) */
export const mailRaw = (m: Mail) => Buffer.from(mailText(m)).toString('base64url');

/** 머리 값(이름은 대소문자 구분 없이) */
export function headerOf(p: Part | undefined, name: string): string | undefined {
  const h = p?.headers?.find((x) => x.name?.toLowerCase() === name.toLowerCase());
  return typeof h?.value === 'string' ? h.value : undefined;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** 자주 쓰는 HTML 문자 참조만 푼다(Gmail snippet과 HTML 본문). */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (all, e: string) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? all;
    const n = e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
  });
}

/** HTML → 글. 스크립트·스타일은 버리고 줄을 나누는 태그는 줄바꿈으로 둔다. */
export function htmlText(html: string): string {
  const text = html
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '');
  return decodeEntities(text)
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n[\s]*\n\s*/g, '\n\n')
    .trim();
}

const isAttachment = (p: Part) => Boolean(p.filename);

/** 부분의 본문을 Content-Type charset으로 푼다(모르는 charset이면 UTF-8). */
function decodePart(p: Part): string {
  const charset = /charset="?([\w.:-]+)"?/i.exec(headerOf(p, 'Content-Type') ?? '')?.[1] ?? 'utf-8';
  const bytes = Buffer.from(p.body?.data ?? '', 'base64url');
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

function walk(p: Part | undefined, out: Part[] = []): Part[] {
  if (!p) return out;
  out.push(p);
  for (const c of p.parts ?? []) walk(c, out);
  return out;
}

/**
 * 본문 후보. 첨부 파일 부분과 첨부된 메일(message/rfc822)에서는 아래로 내려가지 않는다
 * (첨부 메일 속 파일 이름 없는 본문이 원래 메일 본문으로 뽑히지 않게).
 */
function bodyParts(p: Part | undefined, out: Part[] = []): Part[] {
  if (!p || isAttachment(p) || p.mimeType?.toLowerCase() === 'message/rfc822') return out;
  if (p.body?.data) out.push(p);
  for (const c of p.parts ?? []) bodyParts(c, out);
  return out;
}

/** 본문 글. text/plain을 먼저 쓰고, 없으면 text/html을 글로 바꾼다. 첨부 파일·첨부 메일은 건너뛴다. */
export function messageText(payload: Part | undefined): string {
  const parts = bodyParts(payload);
  const plain = parts.find((p) => p.mimeType === 'text/plain');
  if (plain) return decodePart(plain);
  const html = parts.find((p) => p.mimeType === 'text/html');
  return html ? htmlText(decodePart(html)) : '';
}

/** 첨부 파일 이름만(내용은 받지 않는다) */
export const attachmentNames = (payload: Part | undefined) =>
  walk(payload).flatMap((p) => (isAttachment(p) ? [p.filename as string] : []));
