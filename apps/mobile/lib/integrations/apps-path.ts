import { personalServer } from "../settings/personal-server";

/** 앱을 연결하러 가는 화면. 모아에서는 '연결' 탭이 먼저고, 나머지 앱은 그 안에서 연다. */
export function appsPath() {
  return personalServer() ? "/today?section=connections" : "/integrations";
}

/** 그 화면을 떠나면 연결된 앱이 달라졌을 수 있다. */
export const isAppsPath = (pathname: string) =>
  pathname === "/integrations" || (personalServer() && pathname === "/today");
