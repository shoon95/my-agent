// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { ContextMenu, ContextMenuTrigger } from "@rakazo/ui-web";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { BotContextMenu } from "./bot-context-menu";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => document.body.replaceChildren());

it.each([
  [true, "Group settings"],
  [false, "Edit Profile"],
])("그룹이면 그룹 설정이라고 부른다 (%s)", async (isGroup, label) => {
  i18n.loadAndActivate({ locale: "en", messages: {} });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const noop = vi.fn();
  await act(async () =>
    root.render(
      <I18nProvider i18n={i18n}>
        <ContextMenu open>
          <ContextMenuTrigger />
          <BotContextMenu
            bot={{ name: "Trip", pinned: false, sectionId: null, unread: false }}
            isGroup={isGroup}
            sections={[]}
            snoozed={false}
            onClose={noop}
            onTogglePinned={noop}
            onMoveToSection={noop}
            onCreateSection={noop}
            onToggleUnread={noop}
            onSnooze={noop}
            onEdit={noop}
            onDuplicate={noop}
            onExportChat={noop}
          />
        </ContextMenu>
      </I18nProvider>,
    ),
  );
  const items = [...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent);
  expect(items).toContain(label);
  expect(items.filter((item) => item === "Group settings" || item === "Edit Profile")).toHaveLength(
    1,
  );
  await act(async () => root.unmount());
});
