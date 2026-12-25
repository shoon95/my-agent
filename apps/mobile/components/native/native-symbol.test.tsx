import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { NativeSymbol } from "./native-symbol";

type IconProps = { name: string; importantForAccessibility?: string };

const Icon = vi.hoisted(() => ({ name, importantForAccessibility }: IconProps) => (
  <span data-icon={name} data-spoken={importantForAccessibility} />
));

vi.mock("../../lib/native/native", () => ({ useMobileTokens: () => ({ foreground: "#111" }) }));
vi.mock("expo-symbols", () => ({
  SymbolView: ({ fallback }: { fallback: ReactNode }) => fallback,
}));
vi.mock("@react-native-vector-icons/ionicons", () => ({ default: Icon }));
vi.mock("@react-native-vector-icons/material-design-icons", () => ({ MaterialDesignIcons: Icon }));

it.each([
  ["an Ionicons icon", "person-outline", "person-outline"],
  ["a Material icon", { material: "brain" }, "brain"],
] as const)("keeps %s out of its row's spoken name on Android", (_kind, android, name) => {
  expect(renderToStaticMarkup(<NativeSymbol ios="person" android={android} />)).toBe(
    `<span data-icon="${name}" data-spoken="no"></span>`,
  );
});
