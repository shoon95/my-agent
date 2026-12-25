/** 자판만큼 아래를 비우지 않는 화면. */
const LEFT_ALONE = new Set([
  // 글 칸을 스스로 자판 위로 올린다.
  "thread",
  "group-thread",
  "new-group",
  "share",
  "mail/index",
  "computer",
  // 안드로이드의 시트는 자판만큼 스스로 올라온다.
  "invite",
  "new-organization",
  "page-share",
  // 안쪽 화면마다 따로 비운다.
  "(settings)",
  // 글 칸이 없다. 위에 뜬 창의 자판 때문에 뒤의 목록이 움직이지 않게 둔다.
  "index",
]);

/**
 * 안드로이드는 자판이 떠도 창이 줄지 않고, 스크롤 칸이 스스로 밀려 올라오는 설정은 아이폰에만 있다.
 * 그래서 따로 피하지 않는 화면은 모두 아래를 자판만큼 비운다. 새 화면은 여기 적지 않으면 비워진다.
 */
export function screenMakesKeyboardRoom(os: string, route: string): boolean {
  return os === "android" && !LEFT_ALONE.has(route);
}
