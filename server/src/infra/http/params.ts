/** 목록 쿼리: limit은 1~200 정수(기본 50), before는 양의 정수일 때만 쓴다. */
export function pageParams(url: URL): { limit: number; before?: number } {
  const raw = Math.trunc(Number(url.searchParams.get('limit') ?? 50));
  const limit = Number.isFinite(raw) && raw > 0 ? Math.min(raw, 200) : 50;
  const b = Math.trunc(Number(url.searchParams.get('before')));
  return { limit, before: Number.isFinite(b) && b > 0 ? b : undefined };
}
