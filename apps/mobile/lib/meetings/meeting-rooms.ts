export type Room = {
  id: string;
  title: string;
  status: string;
  created: number;
  error?: string;
  capturing: boolean;
  captions?: "active" | "waiting" | "error";
  paired: number;
  publicReplies: number;
  publicOffers: number;
  hostMode: number;
  retryable: boolean;
  hasOffer: number;
};

const status: Record<string, string> = {
  joining: "입장 기다리는 중",
  waiting: "입장 기다리는 중",
  joined: "참가 중",
  leaving: "녹화 정리 중",
  processing: "녹화 처리 중",
  ready: "회의록 완성",
  failed: "확인 필요",
  ended: "회의 종료",
};

export const canLeave = (room: Room) => ["joining", "waiting", "joined"].includes(room.status);

/** 회의의 상태. 내가 답할 것이 있으면 그것이 맨 앞이다. */
export function roomStates(room: Room, pendingRooms: string[]) {
  return [
    pendingRooms.includes(room.id) ? "승인 대기" : "",
    room.hasOffer ? "조사 제안" : "",
    status[room.status] ?? "",
    room.status === "joined" && room.capturing ? "녹화 중" : "",
  ].filter(Boolean);
}

export const roomDate = (room: Room) =>
  new Date(room.created).toLocaleString("ko-KR", {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
