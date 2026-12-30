import { botEyeColor, lightTokens } from "@rakazo/ui-tokens";
import type { AvatarEyes } from "./avatar-shape.js";
import { contrastRatio } from "./bot-avatar-colors.js";
import type { LogoAvatarActivity } from "./logo-avatar-activity.js";

export const LOGO_AVATAR_VIEWBOX = "0 0 100 100";

/** The body (and the eyes on it) sits this far down its plate. */
export const LOGO_AVATAR_BODY_Y = 9;

/** Oval eyes, in the body's own coordinates. */
export const LOGO_AVATAR_EYES: AvatarEyes = {
  width: 9.6,
  height: 11.4,
  leftCx: 35.5,
  rightCx: 64.5,
  cy: 47,
};

/** Dark eyes while they read on the body, otherwise whichever page color contrasts more. */
export function logoAvatarEyeInk(
  bodyColor: string,
  page: { background: string; foreground: string } = lightTokens,
): string {
  if (contrastRatio(bodyColor, botEyeColor) >= 3.5) return botEyeColor;
  return contrastRatio(bodyColor, page.foreground) >= contrastRatio(bodyColor, page.background)
    ? page.foreground
    : page.background;
}

/** 말랑이(두부) 몸의 윤곽. 이음매가 매끈한 3차 곡선 열두 개로 닫힌다. */
export const LOGO_BODY_PATH =
  "M50.000 3.000C56.857 3.000 63.714 3.490 69.985 6.650C76.256 9.809 81.941 15.638 85.176 22.224C88.410 28.811 89.194 36.156 89.500 43.500C89.806 50.844 89.634 58.189 86.705 64.776C83.777 71.362 78.092 77.191 71.515 80.350C64.938 83.510 57.469 84.000 50.000 84.000C42.531 84.000 35.062 83.510 28.485 80.350C21.908 77.191 16.223 71.362 13.295 64.776C10.366 58.189 10.194 50.844 10.500 43.500C10.806 36.156 11.590 28.811 14.824 22.224C18.059 15.638 23.744 9.809 30.015 6.650C36.286 3.490 43.143 3.000 50.000 3.000Z";
/** 위에서 빛을 받는 윗면. */
export const LOGO_TOP_PATH =
  "M50 6.9C68.26 6.9 76.14 10.34 76.14 17.22C76.14 23.67 65.77 25.82 50 25.82C34.23 25.82 23.86 23.67 23.86 17.22C23.86 10.34 31.74 6.9 50 6.9Z";
/** 왼쪽 아래 모서리의 반짝임. */
export const LOGO_GLOSS_PATH = "M15.8 60C17.5 68.5 21.5 74 28.5 77";
/** 두 볼의 홍조. */
export const LOGO_BLUSH_PATH =
  "M17.5 56.5a6.5 4 0 1 0 13 0a6.5 4 0 1 0 -13 0M69.5 56.5a6.5 4 0 1 0 13 0a6.5 4 0 1 0 -13 0";

/** 두부의 색은 봇마다 같다. 봇의 색은 뒤판이 맡는다. */
export const LOGO_AVATAR_PAINT = {
  light: "#fffaf0",
  mid: "#fbf1df",
  edge: "#ead7b8",
  top: "#fffefb",
  blush: "#ff9c8a",
  blushOpacity: 0.55,
  gloss: "#ffffff",
  glossOpacity: 0.55,
  ink: "#2b2320",
} as const;

/** 봇의 색을 옅게 만든 뒤판. 흰색 계열에서는 흰 두부가 묻히지 않게 푸른 회색을 쓴다. */
export function logoAvatarPlate(hex: string): string {
  const full = hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join("")}` : hex;
  if (contrastRatio(full, "#ffffff") < 1.2) return "#c9d3e0";
  return `#${[1, 3, 5]
    .map((index) => {
      const value = Number.parseInt(full.slice(index, index + 2), 16);
      return Math.round(value + (255 - value) * 0.35)
        .toString(16)
        .padStart(2, "0");
    })
    .join("")}`;
}

/** 지금 하는 일에 맞춘 입. 쉴 때는 웃고, 물을 때는 동그랗고, 일할 때는 다문다. */
export function logoAvatarMouth(activity: LogoAvatarActivity): string {
  if (activity === "idle") return "M45.5 52.5Q50 58 54.5 52.5";
  if (activity === "waiting") return "M48.5 54.5a1.5 1.8 0 1 0 3 0a1.5 1.8 0 1 0 -3 0";
  if (activity === "error") return "M46 55.5Q50 51.5 54 55.5";
  return "M47 54H53";
}
