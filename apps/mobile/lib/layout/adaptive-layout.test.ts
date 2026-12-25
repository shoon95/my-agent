import { describe, expect, it } from "vitest";
import {
  inboxColumn,
  READABLE_COLUMN_WIDTH,
  readableGutter,
  readableGutters,
} from "./adaptive-layout";

describe("adaptive layout", () => {
  it("centres a readable column only when the window is wider than it", () => {
    expect(readableGutter(411)).toBe(0);
    expect(readableGutter(READABLE_COLUMN_WIDTH)).toBe(0);
    expect(readableGutter(1000)).toBe((1000 - READABLE_COLUMN_WIDTH) / 2);
  });

  it("keeps clear of a cutout wider than the centring space", () => {
    expect(readableGutter(411, 24)).toBe(24);
    expect(readableGutter(1000, 24)).toBe((1000 - READABLE_COLUMN_WIDTH) / 2);
  });
});

it("preserves asymmetric safe edges and centres within the usable window", () => {
  expect(readableGutters(466, { left: 40, right: 8 })).toEqual({ left: 40, right: 8 });
  expect(readableGutters(951, { left: 40, right: 8 })).toEqual({ left: 131.5, right: 99.5 });
  expect(readableGutters(669, { left: 0, right: 44 })).toEqual({ left: 0, right: 44 });
  expect(readableGutters(402, { left: 0, right: 0 })).toEqual({ left: 0, right: 0 });
});

describe("inbox column", () => {
  const flush = { left: 0, right: 0 };

  it("measures the margins in the pane, not in the window", () => {
    // 창 전체 폭으로 세면 눕힌 폰에서는 양옆이 97씩, 태블릿에서는 280씩 빠진다.
    expect(inboxColumn(914, flush, 457)).toMatchObject({ width: 457, columnInsets: flush });
    expect(inboxColumn(1280, flush, 640)).toMatchObject({ width: 640, columnInsets: flush });
    const beside = { left: 0, right: 24 };
    expect(inboxColumn(914, beside, 457).columnInsets).toEqual(beside);
    expect(inboxColumn(914, flush)).toMatchObject({
      width: 914,
      columnInsets: { left: 97, right: 97 },
    });
  });

  it("tightens rows in a narrow pane, not in a narrow window", () => {
    expect(inboxColumn(914, flush, 305).compactRows).toBe(true);
    expect(inboxColumn(914, flush, 457).compactRows).toBe(false);
    expect(inboxColumn(320, flush).compactRows).toBe(false);
  });
});
