import type { MobileSnapshot } from "../api/mobile-types";

/** `unknown`: 서버가 아직 알려 주지 않았다. 임시 대화일 수 있다. */
type SideChatKind = "ordinary" | "temporary" | "unknown";

/** 앱이 켜진 동안 서버가 알려 준 종류. 종류는 대화를 열 때 정해지고 바뀌지 않는다. */
const kinds = new Map<string, SideChatKind>();

export function noteSideChat({
  id,
  temporaryUntil,
}: {
  id: string;
  temporaryUntil?: string | null;
}) {
  // 임시 대화로 알려진 것은 표시가 빠진 답이 와도 임시 대화다.
  if (kinds.get(id) !== "temporary") kinds.set(id, temporaryUntil ? "temporary" : "ordinary");
}

export function sideChatKind(id: string): SideChatKind {
  return kinds.get(id) ?? "unknown";
}

/**
 * 보고 있는 곁가지의 종류. 알림으로 연 대화는 목록을 거치지 않아, 대화를 읽은 답으로만 안다.
 * 옛 서버는 표시를 보내지 않는데, 임시 대화도 없다.
 */
export function shownSideChatKind(
  id: string,
  snap: Pick<MobileSnapshot, "threadId" | "temporaryUntil"> | null,
): SideChatKind {
  if (snap?.threadId === id) noteSideChat({ id, temporaryUntil: snap.temporaryUntil });
  return sideChatKind(id);
}
