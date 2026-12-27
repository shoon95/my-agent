import type { ReactElement, ReactNode } from "react";
import { expect, it, vi } from "vitest";
import {
  HeaderAddButtonFallback,
  HeaderFilterMenuFallback,
  HeaderMoreMenuFallback,
} from "./header-filter-menu";

vi.mock("@expo/ui/community/menu", () => ({ MenuView: () => null }));
vi.mock("react-native", () => ({ View: () => null }));
vi.mock("../../lib/native/native", () => ({
  useMobileTokens: () => ({ foreground: "black" }),
  useResolvedAppearance: () => "light",
}));
vi.mock("./glass-icon-button", () => ({ GlassIconButton: () => null }));
vi.mock("./native-symbol", () => ({ NativeSymbol: () => null }));

type Trigger = ReactElement<Record<string, unknown>>;

it.each([
  ["필터", HeaderFilterMenuFallback],
  ["더보기", HeaderMoreMenuFallback],
])("%s 메뉴는 이름이 있는 44 크기의 버튼으로 연다", (label, Menu) => {
  const menu = Menu({ label, items: [], onSelect: vi.fn() }) as ReactElement<{
    children: ReactNode;
  }>;
  expect((menu.props.children as Trigger).props).toMatchObject({
    accessible: true,
    accessibilityLabel: label,
    accessibilityRole: "button",
    style: { width: 44, height: 44 },
  });
});

it("추가 버튼도 44 크기다", () => {
  const button = HeaderAddButtonFallback({
    ...{ label: "추가", symbol: "plus", disabled: false, onPress: vi.fn() },
  }) as Trigger;
  expect(button.props).toMatchObject({ accessibilityLabel: "추가", size: 44 });
});
