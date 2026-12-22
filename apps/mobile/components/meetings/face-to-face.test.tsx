// @vitest-environment jsdom

import type { ReactNode, Ref } from "react";
import { act, useEffect, useImperativeHandle } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { Turn } from "../../lib/meetings/face-to-face";

type Layout = (event: { nativeEvent: { layout: { y: number; height: number } } }) => void;
const phone = vi.hoisted(() => ({
  turns: [] as unknown[],
  scrollTo: vi.fn(),
  /** What was drawn for the first time. A phone lays out again only what changes its size. */
  drawn: [] as Layout[],
}));

vi.mock("react-native", () => {
  const View = ({ children, onLayout }: { children?: ReactNode; onLayout?: Layout }) => {
    useEffect(() => void (onLayout && phone.drawn.push(onLayout)), []);
    return <div>{children}</div>;
  };
  const ScrollView = (props: {
    children?: ReactNode;
    ref: Ref<unknown>;
    onContentSizeChange: (width: number, height: number) => void;
  }) => {
    useImperativeHandle(props.ref, () => ({ scrollTo: phone.scrollTo }), []);
    useEffect(() => props.onContentSizeChange(300, 1000), []);
    return <div>{props.children}</div>;
  };
  const StyleSheet = { create: (styles: unknown) => styles };
  return { ScrollView, StyleSheet, Text: View, View, useWindowDimensions: () => ({ height: 800 }) };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("expo-keep-awake", () => ({ useKeepAwake: () => undefined }));
vi.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => ({}) }));
vi.mock("../../lib/api/api", () => ({}));
vi.mock("../../lib/appearance/appearance", () => ({ mobileTokens: () => ({}) }));
vi.mock("../../lib/calls/call-session", () => ({ useCallActive: () => false }));
vi.mock("../../lib/i18n/i18n", () => ({ getActiveUiLocale: () => "ko" }));
vi.mock("../../lib/layout/floating-header", () => ({ useFloatingHeaderInset: () => 0 }));
vi.mock("../../lib/layout/side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("../../lib/native/native", () => ({
  useThemedStyles: (create: () => unknown) => create(),
}));
vi.mock("../../lib/navigation/screen-header", () => ({ useScreenHeader: () => undefined }));
vi.mock("../../lib/platform/app-foreground", () => ({}));
vi.mock("../../lib/query/query", () => ({ rpcQuery: () => ({}) }));
vi.mock("../../lib/query/screen-query", () => ({ useScreenQuery: () => ({}) }));
vi.mock("../../lib/voice/voice", () => ({}));
vi.mock("../../lib/voice/voice-clip", () => ({}));
vi.mock("../native/native-action-button", () => ({ NativeActionButton: () => null }));
vi.mock("../native/segmented-pills", () => ({ SegmentedPills: () => null }));
vi.mock("../../lib/meetings/face-to-face", async (original) => ({
  ...(await original<object>()),
  useFaceToFace: () => ({ languages: { mine: "ko", theirs: "en" }, turns: phone.turns }),
}));

import { FaceToFace } from "./face-to-face";

it("moves to a turn that is translated without changing its size", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const draw = async (...turns: Turn[]) => {
    phone.turns = turns;
    await act(async () => root.render(<FaceToFace />));
  };
  const said = { side: "mine", from: "ko", to: "en", text: "얼마예요?" } as const;
  const later: Turn = { ...said, id: 1, translation: "Thank you" };
  await draw({ ...said, id: 0, failed: true }, later);
  // Each half draws the two turns, one under the other.
  expect(phone.drawn).toHaveLength(4);
  phone.drawn.forEach((layOut, i) => {
    layOut({ nativeEvent: { layout: { y: i % 2 ? 300 : 50, height: 60 } } });
  });
  await draw({ ...said, id: 0 }, later);
  phone.scrollTo.mockClear();

  await draw({ ...said, id: 0, translation: "How much is it?" }, later);
  expect(phone.drawn).toHaveLength(4);
  const top = [{ y: 50, animated: false }];
  expect(phone.scrollTo.mock.calls).toEqual([top, top]);
  await act(async () => root.unmount());
});
