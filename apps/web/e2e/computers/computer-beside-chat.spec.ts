import { expect, test } from "@playwright/test";
import {
  activeBotId,
  captureScreenshot,
  completeOnboarding,
  openBotPanel,
  signup,
} from "../helpers/helpers";

test("the computer opens beside the chat, which stays usable, and can fill the window", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signup(page, `beside-${Date.now()}@rakazo.test`, "password12", "Beside");
  await completeOnboarding(page);
  const botId = activeBotId(page);
  let loads = 0;
  await page.route("https://screen.example/**", (route) => {
    loads += 1;
    return route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Test desktop</title><p>Desktop connected</p>",
    });
  });
  const json = (value: unknown) => ({
    contentType: "application/json",
    body: JSON.stringify({ json: value }),
  });
  await page.route("**/rpc/computer/screenUrl", (route) =>
    route.fulfill(json({ url: "https://screen.example/vnc.html" })),
  );
  await openBotPanel(page);
  const panel = page.getByTestId("side-panel");
  const preview = page.getByTestId("computer-preview");
  await preview.hover();
  await preview.getByTestId("computer-preview-open").click();

  const overlay = page.getByTestId("computer-overlay");
  const composer = page.locator('textarea[name="chat-message"]');
  await expect(page.locator('iframe[title="Bot screen"]')).toBeVisible();
  await expect(overlay).toHaveAttribute("data-beside", "true");
  // 옆 패널은 자리를 내주고, 대화와 화면은 겹치지 않는다.
  await expect(panel).toBeHidden();
  const chat = (await page.locator('main[data-space-switch="main"]').boundingBox())!;
  const screen = (await overlay.boundingBox())!;
  expect(chat.width).toBeGreaterThanOrEqual(360);
  expect(screen.width).toBeGreaterThanOrEqual(640);
  expect(screen.x).toBeGreaterThanOrEqual(chat.x + chat.width - 1);
  expect(screen.x + screen.width).toBeLessThanOrEqual(1440);
  // 봇 화면은 받은 자리를 끝까지 채운다.
  const frame = page.locator('iframe[title="Bot screen"]');
  const frameBox = (await frame.boundingBox())!;
  expect(frameBox.width).toBeGreaterThan(screen.width - 2);
  await expect
    .poll(() =>
      frame
        .contentFrame()
        .locator("html")
        .evaluate(() => window.innerWidth),
    )
    .toBe(Math.round(frameBox.width));

  // 대화에서 쓰다 누른 Esc는 화면을 닫지 않는다.
  await composer.fill("이 화면에서 로그인했어");
  await composer.press("Escape");
  await expect(overlay).toBeVisible();
  await captureScreenshot(page, testInfo, "computer-beside-chat");

  // 크기를 바꿔도 화면은 다시 연결되지 않는다.
  const before = loads;
  await overlay.getByRole("button", { name: "Fill the window" }).click();
  await expect(overlay).not.toHaveAttribute("data-beside", "true");
  expect((await overlay.boundingBox())!.width).toBe(1440);
  await captureScreenshot(page, testInfo, "computer-fills-window");
  await overlay.getByRole("button", { name: "Show beside the chat" }).click();
  await expect(overlay).toHaveAttribute("data-beside", "true");
  expect(loads).toBe(before);

  // 나란히 놓이는 가장 좁은 창에서도 대화의 너비가 남는다.
  const sidebar = 1440 - chat.width - screen.width;
  await page.setViewportSize({ width: Math.ceil(sidebar) + 1080, height: 900 });
  await expect(overlay).toHaveAttribute("data-beside", "true");
  const narrowChat = (await page.locator('main[data-space-switch="main"]').boundingBox())!;
  expect(narrowChat.width).toBeGreaterThanOrEqual(359);

  // 좁아지면 창을 채우고, 닫으면 있던 패널이 돌아온다.
  await page.setViewportSize({ width: 900, height: 800 });
  await expect(overlay).not.toHaveAttribute("data-beside", "true");
  await page.setViewportSize({ width: 1440, height: 900 });
  await overlay.getByRole("button", { name: "Close computer" }).click();
  await expect(overlay).toHaveCount(0);
  await expect(panel).toBeVisible();
  await expect(composer).toHaveValue("이 화면에서 로그인했어");
  expect(activeBotId(page)).toBe(botId);
});
