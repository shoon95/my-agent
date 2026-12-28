import { expect, it } from "vitest";
import { mcpSignInRedirect } from "./mcp-sign-in-redirect.js";

const callback = (origin: string) => `${origin}/mcp/oauth/callback`;
const env = {
  webOrigin: "https://moa.example.test",
  extraAuthOrigins: [
    "https://moa.example.test",
    "http://127.0.0.1:18494",
    "http://192.168.0.5:5173",
  ],
};
const registered = callback(env.webOrigin);

it("앱을 연 주소로 돌아오게 한다", () => {
  const mac = callback("http://127.0.0.1:18494");
  expect(mcpSignInRedirect({}, env)).toBe(registered);
  expect(mcpSignInRedirect({ redirectUri: registered }, env)).toBe(registered);
  expect(mcpSignInRedirect({ redirectUri: mac }, env)).toBe(mac);
  // 데스크톱 앱은 앱으로 넘겨받고, 집 밖의 http 주소는 서비스가 받지 않는다.
  expect(mcpSignInRedirect({ redirectUri: mac, client: "desktop" }, env)).toBe(registered);
  expect(mcpSignInRedirect({ redirectUri: callback("http://192.168.0.5:5173") }, env)).toBe(
    registered,
  );
});

it.each([
  callback("https://evil.example.test"),
  callback("http://127.0.0.1:9999"),
  "http://127.0.0.1:18494/other",
  `${callback("http://127.0.0.1:18494")}?next=1`,
])("설정에 없는 주소로는 시작하지 않는다: %s", (redirectUri) => {
  expect(mcpSignInRedirect({ redirectUri }, env)).toBeUndefined();
});
