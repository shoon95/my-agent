import { BOT_COLOR_LIST } from "@rakazo/contracts";
import type { LogoAvatarActivity } from "@rakazo/core";
import {
  contrastRatio,
  LOGO_AVATAR_PAINT,
  logoAvatarPlate,
  seededLogoAvatarColor,
} from "@rakazo/core";
import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BotAvatar } from "./bot-avatar.js";
import { LogoAvatar } from "./logo-avatar.js";

describe("logo-derived avatar prototype", () => {
  it("uses the shared identity colour during SSR when no saved choice is supplied", () => {
    for (const identity of ["seed-bot-1", "seed-bot-2"]) {
      const expected = seededLogoAvatarColor(identity);
      expect(renderToString(<LogoAvatar identity={identity} />)).toContain(
        `data-color="${expected}"`,
      );
      expect(
        renderToString(<BotAvatar color="" identity={identity} avatarSet="rakazo" />),
      ).toContain(`data-color="${expected}"`);
    }
  });
  it("renders the eye-free brand body with vector eyes and an accessible name", () => {
    const html = renderToString(<LogoAvatar activity="reading" label="Inbox is reading" />);
    expect(html).toContain('data-vector-body="true"');
    expect(html).not.toContain("<image");
    expect(html).not.toContain("<filter");
    expect(html).toContain("logo-avatar-gaze");
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Inbox is reading"');
  });

  it("gives repeated avatars unique local clip and gradient references", () => {
    const html = renderToString(
      <>
        <LogoAvatar />
        <LogoAvatar />
      </>,
    );
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(4);
  });

  it.each([16, 20])("keeps %spx avatars still", (size) => {
    const html = renderToString(<LogoAvatar activity="writing" size={size} />);
    expect(html).toContain('data-motion="false"');
    expect(html).toContain('aria-hidden="true"');
  });

  it("leaves an uploaded avatar intact", () => {
    const html = renderToString(<BotAvatar color="data:image/png;base64,abc" avatarSet="rakazo" />);
    expect(html).toContain('src="data:image/png;base64,abc"');
    expect(html).not.toContain("bot-avatar-body.png");
  });

  it("leaves a manually selected shape intact", () => {
    const html = renderToString(<BotAvatar color="#8B5CF6::shape_3" avatarSet="rakazo" />);
    expect(html).toContain("rakazo-shape-avatar");
    expect(html).not.toContain("bot-avatar-body.png");
  });

  it("does not load arbitrary avatar URLs", () => {
    const html = renderToString(<LogoAvatar avatarValue="https://example.test/track.png" />);
    expect(html).not.toContain("example.test");
    expect(html).toContain('data-vector-body="true"');
    expect(html).not.toContain("<image");
  });

  it.each([...BOT_COLOR_LIST.map(({ hex }) => hex), "#101014"])(
    "puts %s behind the tofu, apart from its body",
    (hex) => {
      const html = renderToString(<LogoAvatar identity="plate" avatarValue={hex} />);
      const plate = logoAvatarPlate(hex);
      expect(html).toContain(`data-color="${hex}"`);
      expect(html).toContain(`fill="${plate}"`);
      expect(contrastRatio(plate, LOGO_AVATAR_PAINT.mid)).toBeGreaterThan(1.25);
    },
  );

  it("changes the mouth with the activity", () => {
    const mouth = (activity: LogoAvatarActivity) =>
      renderToString(<LogoAvatar activity={activity} />).match(
        /class="logo-avatar-mouth" d="([^"]+)"/,
      )?.[1];
    expect(new Set([mouth("idle"), mouth("reading"), mouth("waiting"), mouth("error")]).size).toBe(
      4,
    );
  });
});
