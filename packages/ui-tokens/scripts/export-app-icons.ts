import { mkdir, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = new URL("../../../", import.meta.url);
const path = (name: string) => fileURLToPath(new URL(name, root));
const sources = "packages/ui-tokens/assets/app-icons";

const variants = (await readdir(path(sources)))
  .filter((file) => file.endsWith(".png"))
  .map((file) => ({ id: file.slice(0, -4), square: path(`${sources}/${file}`) }));
const icons = [{ id: "default", square: path("apps/mobile/assets/icon.png") }, ...variants];

// The pre-Tahoe Dock shape: a rounded plate inset from the canvas, with a soft shadow below it.
async function macIcon(square: string, size = 512) {
  const at = (value: number) => Math.round((value * size) / 512);
  const plateSize = at(412);
  const inset = at(50);
  const mask = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${plateSize}" height="${plateSize}"><rect width="${plateSize}" height="${plateSize}" rx="${at(92)}" fill="white"/></svg>`,
  );
  const shadow = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect x="${inset}" y="${inset + at(6)}" width="${plateSize}" height="${plateSize}" rx="${at(92)}" fill="black" fill-opacity="0.45"/></svg>`,
  );
  const plate = await sharp(square)
    .resize(plateSize, plateSize)
    .composite([{ input: mask, blend: "dest-in" }])
    .png()
    .toBuffer();
  const base = await sharp(shadow).blur(at(8)).png().toBuffer();
  return sharp(base)
    .composite([{ input: plate, top: inset, left: inset }])
    .png()
    .toBuffer();
}

for (const dir of [
  "apps/desktop/assets/app-icons",
  "apps/exact/assets/app-icons",
  "apps/mobile/assets/app-icons",
  "apps/web/public/app-icons",
]) {
  await mkdir(path(dir), { recursive: true });
}
for (const { id, square } of icons) {
  await sharp(await macIcon(square)).toFile(path(`apps/desktop/assets/app-icons/${id}-macos.png`));
  await sharp(square)
    .resize(256)
    .png()
    .toFile(path(`apps/desktop/assets/app-icons/${id}.png`));
  // iPhone home screen icons top out at 60pt @3x, so 180px is the largest any device draws.
  await sharp(square)
    .resize(180)
    .png()
    .toFile(path(`apps/mobile/assets/app-icons/${id}.png`));
  // Exact's iOS build takes 1024px alternates and generates the device sizes.
  if (id !== "default") {
    await sharp(square)
      .resize(1024)
      .png({ palette: true, colours: 256, dither: 0 })
      .toFile(path(`apps/exact/assets/app-icons/${id}.png`));
  }
  await sharp(square)
    .resize(128)
    .webp({ quality: 88 })
    .toFile(path(`apps/web/public/app-icons/${id}.webp`));
}
// 개발용으로 띄운 맥 앱의 Dock 아이콘은 두 배 크기로 따로 둔다.
await sharp(await macIcon(path("apps/mobile/assets/icon.png"), 1024)).toFile(
  path("apps/desktop/assets/icon-macos.png"),
);
