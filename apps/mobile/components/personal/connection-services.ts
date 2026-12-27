/** 연결 화면의 줄과 상세가 함께 쓰는 서비스 목록. 차례대로 보인다. */
export const connectionServices = [
  {
    id: "gmail",
    group: "메일과 일정",
    title: "Gmail",
    detail: "메일 정리하고 답장 쓰기",
    asks: ["오늘 온 메일 중에 답장할 것 알려 줘", "이번 주 중요한 메일만 요약해 줘"],
  },
  {
    id: "google-calendar",
    group: "메일과 일정",
    title: "Google 캘린더",
    detail: "일정 확인하고 넣기",
    asks: ["이번 주 일정 알려 줘", "다음 주에 비는 시간 찾아 줘"],
  },
  {
    id: "google-drive",
    group: "메일과 일정",
    title: "Google 드라이브",
    detail: "파일 찾고 정리하기",
    asks: ["최근에 고친 파일 보여 줘"],
  },
  {
    id: "naver",
    group: "메일과 일정",
    title: "네이버",
    detail: "메일, 캘린더, 지도, 예약",
    asks: ["네이버 메일에 온 중요한 소식 알려 줘"],
  },
  {
    id: "alerts",
    group: "휴대폰",
    title: "앱 알림",
    detail: "배송과 일정 변경 알아채기",
    asks: [],
  },
  {
    id: "birthdays",
    group: "휴대폰",
    title: "연락처 생일",
    detail: "생일을 미리 알려 주기",
    asks: [],
  },
  {
    id: "phone",
    group: "휴대폰",
    title: "문자, 연락처, 일정",
    detail: "골라서 비서에게 주기",
    asks: [],
  },
  {
    id: "people",
    group: "사람과 금고",
    title: "다른 사람",
    detail: "서로 비는 시간에 약속 잡기",
    asks: [],
  },
] as const;

export type ConnectionId = (typeof connectionServices)[number]["id"];
export const connectionService = (id?: string) => connectionServices.find((item) => item.id === id);
