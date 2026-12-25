/** Widest the thread and inbox columns grow on an unfolded foldable or a tablet. */
export const READABLE_COLUMN_WIDTH = 720;

/** Widest a standalone form, such as sign-in or plans, grows on a tablet. */
export const FORM_COLUMN_WIDTH = 480;

// A list narrower than this, beside something else, uses tighter rows.
const COMPACT_LIST_WIDTH = 360;

/**
 * Side space that centres a readable column in a wide window. Zero on a phone, unless a
 * display cutout or system bar needs more than the column leaves.
 */
export function readableGutter(windowWidth: number, edgeInset = 0): number {
  return Math.max(0, edgeInset, (windowWidth - READABLE_COLUMN_WIDTH) / 2);
}

/** Centre in the usable area while preserving each physical safe edge independently. */
export function readableGutters(windowWidth: number, insets: { left: number; right: number }) {
  const extra = readableGutter(windowWidth - insets.left - insets.right);
  return { left: insets.left + extra, right: insets.right + extra };
}

/**
 * 대화 목록의 양옆 여백과 줄 모양. 목록이 창의 일부만 쓰면 `paneWidth`가 그 폭이다.
 * 창 전체 폭으로 여백을 세면 이름이 들어갈 자리가 없어진다.
 */
export function inboxColumn(
  windowWidth: number,
  insets: { left: number; right: number },
  paneWidth?: number,
) {
  const width = paneWidth ?? windowWidth;
  const columnInsets = readableGutters(width, insets);
  const rowWidth = width - columnInsets.left - columnInsets.right;
  const compactRows = paneWidth !== undefined && rowWidth < COMPACT_LIST_WIDTH;
  return { width, columnInsets, compactRows };
}
