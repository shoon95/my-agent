import { mcpOAuthCallbackUri } from "@rakazo/adapters";
import { isLoopbackHost } from "@rakazo/contracts/network-host";
import type { AppEnv } from "../env.js";

/**
 * 로그인이 끝나고 돌아올 주소. 앱을 여는 주소가 둘 이상이면(맥은 집 안 주소, 폰은 인터넷 주소) 로그인한 화면이
 * 있는 그 주소로 돌아온다. 설정에 없는 주소로는 로그인을 시작하지 않는다.
 */
export function mcpSignInRedirect(
  input: { redirectUri?: string; client?: string },
  env: Pick<AppEnv, "webOrigin"> & Partial<Pick<AppEnv, "extraAuthOrigins">>,
): string | undefined {
  const registered = mcpOAuthCallbackUri(env.webOrigin);
  if (!input.redirectUri) return registered;
  const asked = new URL(input.redirectUri);
  if (asked.href === registered) return registered;
  const extra = env.extraAuthOrigins?.some((origin) => mcpOAuthCallbackUri(origin) === asked.href);
  if (!extra) return undefined;
  // 데스크톱 앱은 어느 주소로 돌아와도 앱으로 넘겨받는다. 서비스는 집 밖의 http 주소를 받지 않는다.
  const usable = asked.protocol === "https:" || isLoopbackHost(asked.hostname);
  return input.client || !usable ? registered : asked.href;
}
