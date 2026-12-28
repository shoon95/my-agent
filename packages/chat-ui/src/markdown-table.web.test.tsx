// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ChatMarkdown } from "./markdown.web";

describe("web markdown table text direction", () => {
  it("sets dir='rtl' on RTL tables even inside an LTR message", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const markdown = [
      "English lead-in paragraph.",
      "",
      "| منبع | آخرین تاریخ محتوا |",
      "| :--- | --- |",
      "| The Hacker News | ۵ دسامبر |",
      "",
      "| Item | Qty |",
      "| --- | --- |",
      "| Apple | 5 |",
    ].join("\n");

    await act(async () => {
      root.render(
        <div dir="auto">
          <ChatMarkdown>{markdown}</ChatMarkdown>
        </div>,
      );
    });

    const tables = [...container.querySelectorAll<HTMLTableElement>("table.rk-table")];
    expect(tables).toHaveLength(2);
    expect(tables[0]?.getAttribute("dir")).toBe("rtl");
    expect(tables[0]?.querySelectorAll("thead th")[0]?.className).toContain("rk-align-left");
    expect(tables[0]?.querySelectorAll("thead th")[1]?.className).toBe("");
    expect(tables[1]?.hasAttribute("dir")).toBe(false);

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});

it.each([false, true])("어긋나게 쓴 표도 표로 그리고 뒤에 붙은 글은 표 밖에 둔다", (streaming) => {
  const markdown = "**일정**\n| A | B |\n|---|---|---|\n| 1 | 2 |\n더 볼까요?";
  const view = document.createElement("div");
  view.innerHTML = renderToStaticMarkup(
    <ChatMarkdown streaming={streaming}>{markdown}</ChatMarkdown>,
  );
  expect(view.querySelectorAll("table.rk-table tbody tr")).toHaveLength(1);
  expect(view.querySelector("table")?.textContent).not.toContain("더 볼까요?");
});

it("한 칸짜리 표 뒤에 붙은 글도 표 밖에 둔다", () => {
  const view = document.createElement("div");
  view.innerHTML = renderToStaticMarkup(
    <ChatMarkdown>{"| 할 일 |\n|---|\n| 전화하기 |\n더 볼까요?"}</ChatMarkdown>,
  );
  expect(view.querySelector("table")?.textContent).not.toContain("더 볼까요?");
});
