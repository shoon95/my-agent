import { act, createContext, createElement, useContext } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

// @vitest-environment jsdom
vi.mock("@rakazo/chat-ui/native", () => ({
  LinkFaviconsContext: createContext("아이콘을 부르는 곳"),
  RemoteImagesContext: createContext(true),
}));

import { LinkFaviconsContext, RemoteImagesContext } from "@rakazo/chat-ui/native";
import { ThreadWebRequests } from "./thread-web-requests";

it("막은 대화에서만 링크 아이콘과 웹 그림을 부르지 않는다", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let seen: unknown[] = [];
  function Reply() {
    seen = [useContext(LinkFaviconsContext), useContext(RemoteImagesContext)];
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const show = (blocked: boolean) =>
    act(() =>
      root.render(<ThreadWebRequests blocked={blocked}>{createElement(Reply)}</ThreadWebRequests>),
    );
  show(false);
  expect(seen).toEqual(["아이콘을 부르는 곳", true]);
  show(true);
  expect(seen).toEqual([null, false]);
});
