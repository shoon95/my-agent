import { phoneAppUserAgent } from "@rakazo/contracts";
import { expect, it } from "vitest";
import { signedInDeviceName } from "./signed-in-devices.js";

const webkit = "AppleWebKit/537.36 (KHTML, like Gecko)";
const windows = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${webkit}`;
const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15";
const android = `Mozilla/5.0 (Linux; Android 15; K) ${webkit}`;

it.each([
  [phoneAppUserAgent("1.2.3", "moto g(60)", "Android"), "moto g(60) (Android)"],
  [phoneAppUserAgent(undefined, "iPhone", "iOS"), "iPhone (iOS)"],
  [phoneAppUserAgent("1.2.3", "폰\n", "Android"), "Android"],
  ["Rakazo Paired Phone: Kitchen", "Kitchen"],
  [`${windows} Chrome/140.0.0.0 Safari/537.36`, "Chrome (Windows)"],
  [`${windows} Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0`, "Edge (Windows)"],
  [`${windows} Chrome/138.0.0.0 Whale/4.33 Safari/537.36`, "Whale (Windows)"],
  [
    `${android} SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36`,
    "Samsung Internet (Android)",
  ],
  [
    `${mac} ${webkit} Rakazo/0.1.0 Chrome/140.0.0.0 Electron/38.0.0 Safari/537.36`,
    "Rakazo (macOS)",
  ],
  [
    `${mac} AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15`,
    "Safari (macOS)",
  ],
  [`${iphone} (KHTML, like Gecko) CriOS/140.0 Mobile/15E148 Safari/604.1`, "Chrome (iOS)"],
  ["Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", "Firefox (Linux)"],
  ["okhttp/4.12.0", null],
  ["Dalvik/2.1.0 (Linux; U; Android 15; Test Phone 1 Build/1)", null],
  ["", null],
  [null, null],
])("names %j", (userAgent, name) => {
  expect(signedInDeviceName(userAgent)).toBe(name);
});
