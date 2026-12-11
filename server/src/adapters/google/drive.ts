import { randomBytes } from 'node:crypto';

/**
 * 드라이브 검색어(q) 만들기, 파일 내용을 어떻게 읽을지 고르기, multipart 올리기 본문 만들기. 네트워크는 부르지 않는다.
 */

/** 사용자가 고르는 종류 → Drive mimeType */
export const DRIVE_TYPES = {
  doc: 'application/vnd.google-apps.document',
  sheet: 'application/vnd.google-apps.spreadsheet',
  slide: 'application/vnd.google-apps.presentation',
  pdf: 'application/pdf',
  folder: 'application/vnd.google-apps.folder',
} as const;
export type DriveType = keyof typeof DRIVE_TYPES | 'any';

/**
 * Drive 검색 문법의 글 값('...') 안에 넣을 수 있게 `\`와 `'`를 `\`로 막는다.
 * 사용자 글이 따옴표를 닫고 `or ...` 같은 조건을 끼워 넣지 못한다.
 */
export const quote = (s: string) => `'${s.replace(/[\\']/g, '\\$&')}'`;

/** 이름·본문에 글이 들어 있고 휴지통에 없는 파일. type이 있으면 그 종류만. */
export function searchQuery(text: string, type: DriveType): string {
  const v = quote(text);
  const q = `(name contains ${v} or fullText contains ${v}) and trashed = false`;
  return type === 'any' ? q : `${q} and mimeType = ${quote(DRIVE_TYPES[type])}`;
}

/** mimeType → 짧은 종류 이름(알려진 것만, 나머지는 mimeType 그대로) */
export function kindOf(mimeType: string): string {
  const found = Object.entries(DRIVE_TYPES).find(([, m]) => m === mimeType);
  return found ? found[0] : mimeType;
}

/** 일반 파일을 글로 바로 받을 수 있는 최대 크기(바이트) */
export const MAX_MEDIA_BYTES = 1_000_000;

const TEXT_APP = /^application\/(json|xml|javascript|x-yaml|yaml|x-sh|sql|csv|x-ndjson)$/;

/** 글로 다룰 수 있는 일반 파일 종류(text/*, JSON·XML 등). Google 형식은 아니다. */
export const isTextType = (mimeType: string) =>
  mimeType.startsWith('text/') || TEXT_APP.test(mimeType) || /\+(json|xml)$/.test(mimeType);

/**
 * 글로 내용을 바꿀 수 있는 종류: Google 문서와 글 파일.
 * 스프레드시트는 아니다. 파일 전체를 글로 바꾸면 읽지 않은 다른 탭과 수식까지 사라진다(읽기는 첫 탭만 CSV로 받는다).
 * 그 밖의 Google 형식(프레젠테이션 등)·폴더·PDF·이미지도 아니다.
 */
export function editable(mimeType: string): boolean {
  return mimeType === DRIVE_TYPES.doc || mimeType.startsWith('text/') || TEXT_APP.test(mimeType);
}

/**
 * 파일 내용을 어떻게 받을지. Google 문서·프레젠테이션은 글로, 스프레드시트는 CSV(첫 시트)로 내보내고,
 * 글 파일은 1MB 이하일 때만 그대로 받는다. 그 밖(PDF, 이미지, 큰 파일, 폴더 등)은 읽지 않는다.
 */
export function readPlan(
  mimeType: string,
  size: number | undefined,
): { export: string } | { media: true } | { unreadable: string } {
  if (mimeType === DRIVE_TYPES.doc || mimeType === DRIVE_TYPES.slide) return { export: 'text/plain' };
  if (mimeType === DRIVE_TYPES.sheet) return { export: 'text/csv' };
  if (!isTextType(mimeType))
    return {
      unreadable: '이 종류는 내용을 읽을 수 없어요(글 파일과 Google 문서·시트·프레젠테이션만 읽어요).',
    };
  if (size === undefined || size > MAX_MEDIA_BYTES)
    return { unreadable: '파일이 커서(1MB 넘음) 내용을 읽을 수 없어요.' };
  return { media: true };
}

/** 올릴 때 쓰는 내용 형식 → 내용 mimeType과 Google 형식으로 바꿀 때의 mimeType */
export const UPLOAD_FORMATS = {
  text: { type: 'text/plain', google: DRIVE_TYPES.doc },
  markdown: { type: 'text/markdown', google: DRIVE_TYPES.doc },
  csv: { type: 'text/csv', google: DRIVE_TYPES.sheet },
} as const;

/** multipart/related 본문(JSON 메타데이터 + 내용). 경계 문자열은 내용에 없는 무작위 값이다. */
export function multipart(metadata: object, content: string, type: string): { type: string; data: string } {
  let boundary: string;
  do boundary = `my-agent-${randomBytes(12).toString('hex')}`;
  while (content.includes(boundary));
  const data = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    `Content-Type: ${type}; charset=UTF-8`,
    '',
    content,
    `--${boundary}--`,
  ].join('\r\n');
  return { type: `multipart/related; boundary=${boundary}`, data };
}
