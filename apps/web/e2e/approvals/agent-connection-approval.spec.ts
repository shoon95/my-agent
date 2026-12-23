import { expect, test } from "@playwright/test";
import { captureScreenshot } from "../helpers/helpers";

for (const decision of ["approve", "decline"] as const) {
  test(`connection card identifies the requester and ${decision} decision`, async ({
    page,
  }, testInfo) => {
    await page.goto(`/e2e/fixtures/agent-connection-approval.html?decision=${decision}`);
    await expect(
      page.getByText(
        `${decision === "approve" ? "Approve" : "Decline"} connection with “Helper”?`,
        { exact: true },
      ),
    ).toBeVisible();
    await expect(page.getByText("iMessage: +15551234567", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Allow once", exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Always allow this tool", exact: true }),
    ).toHaveCount(0);
    await captureScreenshot(page, testInfo, `agent-connection-${decision}-card`);
    await page.getByRole("button", { name: "Deny", exact: true }).click();
    await expect(page.getByText("Denied", { exact: true })).toBeVisible();
  });
}

test("a card counts the actions it does not show, in two lines above its answers", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/e2e/fixtures/agent-connection-approval.html?batch");
  const all = page.getByRole("button", { name: /^Show all/ });
  await expect(all).toHaveText(/^Show all \(\d+\): Tools \(\d+\), Recipient address, /);
  const [lines, whole] = await all.locator("span").evaluate((names) => {
    const line = Number.parseFloat(getComputedStyle(names).lineHeight);
    return [names.clientHeight / line, names.scrollHeight / line];
  });
  expect(Math.round(lines!)).toBe(2);
  expect(Math.round(whole!)).toBeGreaterThan(2);

  // Text can grow without the window, as when a font loads.
  const before = (await all.textContent())!;
  const detail = page.getByTestId("ask-detail");
  await detail.evaluate((node) => node.style.setProperty("font-size", "20px"));
  await expect(all).not.toHaveText(before);

  // A keyboard opens the rest where it was cut, and keeps its place.
  await all.press("Enter");
  const hide = page.getByRole("button", { name: "Hide", exact: true });
  await expect(hide).toBeFocused();
  await expect(hide).toHaveAttribute("aria-expanded", "true");
  // Nothing can scroll to a line that the card still cuts.
  const last = detail.getByText("tools.mail.sendEmail", { exact: true });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();

  // Closing it from the end brings the card back, whatever a chat has below it.
  await page.addStyleTag({ content: "body { padding-bottom: 3000px }" });
  await hide.press("Enter");
  await expect(all).toBeFocused();
  await expect(all).toBeInViewport();
});
