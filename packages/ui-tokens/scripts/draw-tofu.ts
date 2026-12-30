// 말랑이(두부)로 앱 아이콘의 원본 그림을 만든다. 얼굴의 모양과 색은 봇 얼굴과 같은 정의를 쓴다.
// 실행 순서: draw:tofu, export:brand, export:app-icons.
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import {
  LOGO_AVATAR_EYES as eyes,
  LOGO_BLUSH_PATH,
  LOGO_BODY_PATH,
  LOGO_GLOSS_PATH,
  LOGO_TOP_PATH,
  logoAvatarMouth,
  LOGO_AVATAR_PAINT as paint,
} from "../../core/src/avatars/logo-avatar-art.ts";

const root = new URL("../../../", import.meta.url);
const path = (name: string) => fileURLToPath(new URL(name, root));

/** 아이콘의 뒤판. icon.json의 fill과 같은 색이다. */
const PLATE = "#cfe3ee";
/** 몸의 가운데. 봇 얼굴 좌표 기준이다. */
const CENTER_Y = 43.5;

const eyePair = [eyes.leftCx, eyes.rightCx];
const openEyes = eyePair
  .map(
    (cx) =>
      `<ellipse cx="${cx}" cy="${eyes.cy}" rx="${eyes.width / 2}" ry="${eyes.height / 2}" fill="${paint.ink}"/><circle cx="${cx + 1.5}" cy="${eyes.cy - 2.2}" r="1.5" fill="#fff"/>`,
  )
  .join("");
const mouth = (color: string) =>
  `<path d="${logoAvatarMouth("idle")}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round"/>`;
const tofu = `<path d="${LOGO_BODY_PATH}" fill="url(#body)"/><path d="${LOGO_TOP_PATH}" fill="${paint.top}"/><path d="${LOGO_GLOSS_PATH}" fill="none" stroke="${paint.gloss}" stroke-opacity="${paint.glossOpacity}" stroke-width="3" stroke-linecap="round"/><path d="${LOGO_BLUSH_PATH}" fill="${paint.blush}" fill-opacity="${paint.blushOpacity}"/>${openEyes}${mouth(paint.ink)}`;
/** 몸과 눈, 입만 남긴 한 가지 색 그림. 눈과 입은 뚫려 있다. */
const silhouette = `<mask id="face"><path d="${LOGO_BODY_PATH}" fill="#fff"/>${eyePair.map((cx) => `<ellipse cx="${cx}" cy="${eyes.cy}" rx="6" ry="7.2"/>`).join("")}<path d="M44 54.5Q50 62 56 54.5" fill="none" stroke="#000" stroke-width="3.5" stroke-linecap="round"/></mask><rect width="100" height="100" fill="#fff" mask="url(#face)"/>`;

/** 그림의 가운데를 판의 가운데에 놓고, 두부 100칸이 판의 `scale`배가 되게 그린다. */
async function draw(
  name: string,
  size: number,
  art: string,
  scale: number,
  plate?: string,
  dy = 0,
) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100"><defs><linearGradient id="body" x1="0" y1="0" x2=".25" y2="1"><stop stop-color="${paint.light}"/><stop offset=".55" stop-color="${paint.mid}"/><stop offset="1" stop-color="${paint.edge}"/></linearGradient></defs>${plate ? `<rect width="100" height="100" fill="${plate}"/>` : ""}<g transform="translate(50 ${50 + dy}) scale(${scale}) translate(-50 ${-CENTER_Y})">${art}</g></svg>`;
  const image = sharp(Buffer.from(svg));
  await (plate ? image.flatten() : image).png().toFile(path(name));
}

const knit = "#f4efe6";
const knitShade = "#d9d0c1";
const accessories: Record<string, { front: string; back?: string; scale?: number; dy?: number }> = {
  sunglasses: {
    front: `<g stroke="#fff" stroke-width="2.4"><path d="M11 43L24 42M89 43L76 42" stroke-width="3"/><rect x="22" y="38" width="25" height="19" rx="7" fill="#23262b"/><rect x="53" y="38" width="25" height="19" rx="7" fill="#23262b"/><path d="M47 44Q50 41.5 53 44" fill="none"/></g><path d="M27 45L33 41.5M58 45L64 41.5" stroke="#fff" stroke-opacity=".5" stroke-width="2.2" stroke-linecap="round"/>`,
  },
  headphones: {
    front: `<path d="M9 44C8 -14 92 -14 91 44" fill="none" stroke="#5b6b7a" stroke-width="5.5" stroke-linecap="round"/><g fill="#7f92a3"><rect x="1.5" y="35" width="14" height="25" rx="6.5"/><rect x="84.5" y="35" width="14" height="25" rx="6.5"/></g><g fill="#5b6b7a"><rect x="10.5" y="37" width="6" height="21" rx="3"/><rect x="83.5" y="37" width="6" height="21" rx="3"/></g>`,
    scale: 0.8,
    dy: 3,
  },
  beanie: {
    front: `<circle cx="50" cy="-11" r="8" fill="${knit}"/><path d="M14 23C14 -14 86 -14 86 23Z" fill="#e8735a"/><path d="M34 -1V18M50 -5V18M66 -1V18" stroke="#c95a43" stroke-width="2.5" stroke-linecap="round"/><rect x="9" y="17" width="82" height="14" rx="7" fill="${knit}"/><path d="M21 20V28M32 20V28M43 20V28M57 20V28M68 20V28M79 20V28" stroke="${knitShade}" stroke-width="2.2" stroke-linecap="round"/>`,
    scale: 0.8,
    dy: 6,
  },
  cap: {
    front: `<path d="M17 21C17 -13 81 -13 82 21Z" fill="#3f7fc1"/><path d="M50 -5V20" stroke="#3269a3" stroke-width="2"/><circle cx="50" cy="-5" r="3" fill="#3269a3"/><path d="M44 21C62 14 90 15 99 25C101 28 98 30 94 29C78 25 60 26 45 28C39 28 39 23 44 21Z" fill="#2f639b"/><path d="M17 21Q16 27 21 27L46 27V19Z" fill="#3f7fc1"/>`,
    scale: 0.84,
    dy: 5,
  },
  tie: {
    front: `<path d="M45 63H55L53 69.5L58 84L50 91L42 84L47 69.5Z" fill="#33557f"/><path d="M45 63H55L53 69.5H47Z" fill="#26415f"/><path d="M45.5 77L54 72.5M44 84L57 77.5" stroke="#6f93bd" stroke-width="2"/>`,
  },
  "bow-tie": {
    front: `<path d="M50 70L35 62.5Q31.5 61 31.5 65V76Q31.5 80 35 78.5ZM50 70L65 62.5Q68.5 61 68.5 65V76Q68.5 80 65 78.5Z" fill="#d9483b"/><rect x="45.5" y="65.5" width="9" height="10" rx="3.5" fill="#b2362b"/>`,
  },
  scarf: {
    front: `<path d="M63 68L77 66L81 91Q81 94 78 94.5L70 95.5Q67 96 66.5 93Z" fill="#d96a50"/><path d="M69 90V95M74 89.5V94.5" stroke="#f3c0b0" stroke-width="1.8"/><path d="M10.5 62Q50 77 89.5 62Q92 70 86.5 74Q50 87 13.5 74Q8 70 10.5 62Z" fill="#e8806a"/><path d="M24 67.5L22 76M37 71L36 80M50 72V81.5M63 71L64 80M76 67.5L78 76" stroke="#f3c0b0" stroke-width="2.2" stroke-linecap="round"/>`,
  },
  flower: {
    front: `<g transform="translate(77 13)">${[0, 72, 144, 216, 288].map((angle) => `<ellipse cy="-7.5" rx="5" ry="6.5" fill="#ff9db8" transform="rotate(${angle})"/>`).join("")}<circle r="4.5" fill="#ffd45e"/></g>`,
  },
  sprout: {
    front: `<path d="M50 9Q49 0 50 -6" fill="none" stroke="#4f9d3e" stroke-width="3" stroke-linecap="round"/><path d="M50 -5Q34 -3 33 -16Q48 -18 50 -5Z" fill="#6fbd57"/><path d="M50 -5Q66 -3 67 -16Q52 -18 50 -5Z" fill="#5aa845"/>`,
    scale: 0.84,
    dy: 5,
  },
  feet: {
    back: `<g fill="${paint.edge}"><ellipse cx="34" cy="85" rx="12" ry="7.5"/><ellipse cx="66" cy="85" rx="12" ry="7.5"/></g><g fill="none" stroke="#f3e7d2" stroke-width="10" stroke-linecap="round"><path d="M14 52Q3 48 2 38M86 52Q97 48 98 38"/></g>`,
    front: "",
    scale: 0.78,
  },
};

const assets = "packages/ui-tokens/assets";
await draw(`${assets}/Rakazo.icon/Assets/tofu.png`, 1024, tofu, 0.92);
for (const [id, { front, back = "", scale = 0.92, dy }] of Object.entries(accessories)) {
  await draw(`${assets}/app-icons/${id}.png`, 512, `${back}${tofu}${front}`, scale, PLATE, dy);
}

// Android는 바깥쪽을 기기마다 다른 모양으로 자르므로 안전한 가운데 안에 그린다.
await draw("apps/mobile/assets/adaptive-icon.png", 1024, tofu, 0.62);
await draw("apps/mobile/assets/monochrome-icon.png", 1024, silhouette, 0.62);
await draw("apps/mobile/assets/icon-background.png", 1024, "", 1, PLATE);
await draw("apps/mobile/assets/notification-icon.png", 72, silhouette, 1.1);
await draw("apps/mobile/assets/splash-icon.png", 1024, tofu, 0.55);
await draw("apps/exact/assets/splash.png", 600, tofu, 0.7);
await draw("apps/mobile/assets/app-mark.png", 192, tofu, 0.92, PLATE);
await draw(
  "apps/mobile/ios-widgets/Assets.xcassets/AppMark.imageset/app-mark.png",
  180,
  tofu,
  0.92,
  PLATE,
);
await draw("apps/exact/assets/logo.png", 160, tofu, 0.92, PLATE);
for (const app of ["mobile", "exact"]) {
  await draw(`apps/${app}/assets/icon.png`, 1024, tofu, 0.92, PLATE);
}
