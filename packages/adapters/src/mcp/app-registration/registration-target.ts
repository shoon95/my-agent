import {
  mcpEndpointRequiresOAuthClient,
  mcpOAuthIssuerHint,
  normalizeMcpEndpoint,
} from "@rakazo/core";
import { hostSite } from "@rakazo/core/egress";
import { sensitiveQueryParameter } from "../../integrations/connector-http.js";
import type { ExecutorDeps } from "../../runs/executor/executor-deps.js";
import { keysOn } from "../../secrets/new-key/new-key-page.js";
import { GOOGLE_ISSUER } from "../oauth/mcp-oauth-default-clients.js";
import { SAVE_APP_REGISTRATION } from "./app-registration.tool-definition.js";
import {
  botCanRegister,
  GOOGLE_CONSOLE,
  GOOGLE_KIND,
  GOOGLE_REGISTRATION_URL,
  GOOGLE_SERVICES,
  registrationKind,
} from "./app-registrations.js";
import type { ClientValues } from "./labelled-client.js";
import { labelledClient } from "./labelled-client.js";

/** 봇이 앱을 등록할 곳. 구글 말고는 모두 서버가 알려 준 로그인 서버에서 알아낸다. */
export type RegistrationTarget = {
  /** 등록을 저장하는 이름. */
  kind: string;
  /** 비밀 값을 보낼 로그인 서버. */
  issuer: string;
  /** 승인 카드에 쓰는 이름과, 연결되는 것. */
  name: string;
  services: string;
  /** 앱을 등록하는 화면으로 볼 주소인지. */
  registersAt: (url: URL) => boolean;
  read: (page: Parameters<typeof labelledClient>[0]) => ClientValues;
  /** 구글의 등록 화면. 돌아올 주소와 등록 단추가 한 화면에 있어 더 엄하게 본다. */
  google: boolean;
};

const CLIENT_ID = /^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/;
const CLIENT_SECRET = /^GOCSPX-[A-Za-z0-9_-]{20,}$/;

const GOOGLE: RegistrationTarget = {
  kind: GOOGLE_KIND,
  issuer: GOOGLE_ISSUER,
  name: "Google",
  services: GOOGLE_SERVICES,
  registersAt: (url) => url.origin === GOOGLE_CONSOLE && url.pathname.startsWith("/auth/"),
  read: (page) => ({ ids: keysOn(page, CLIENT_ID), secrets: keysOn(page, CLIENT_SECRET) }),
  google: true,
};

/**
 * 이 서버에 로그인하려면 봇이 앱을 등록해야 하는지와, 그럴 곳. 등록이 필요 없거나 안전하게 할 수 없으면 없다.
 * 서버, 로그인 서버, 등록하는 화면은 모두 한 사이트여야 한다. 다르면 남의 서버가 다른 서비스의 이름을 대고
 * 그 서비스의 로그인이나 비밀 값을 받아 갈 수 있다.
 */
export async function registrationTarget(
  deps: Pick<ExecutorDeps, "inspectMcpOAuth" | "mcpOAuthRedirectUri" | "mcpSourcePresets">,
  endpoint: string | null | undefined,
  signal?: AbortSignal,
): Promise<RegistrationTarget | undefined> {
  // 돌아올 주소로 HTTPS만 받는 서비스가 많다.
  if (!deps.mcpOAuthRedirectUri?.startsWith("https://")) return undefined;
  const server = URL.parse(endpoint ?? "");
  if (!endpoint || server?.protocol !== "https:") return undefined;
  // 비밀 값이 든 주소는 서버를 더할 때도 거절한다.
  if (server.username || server.password || server.hash || sensitiveQueryParameter(server))
    return undefined;
  if (endpoint === GOOGLE_REGISTRATION_URL || botCanRegister(endpoint)) return GOOGLE;
  // 기본 목록에 있는 바로 그 주소는 운영하는 곳을 이미 안다. 다른 서버가 대는 남의 사이트에는 묻지도 않는다.
  const presets = (await deps.mcpSourcePresets?.()) ?? [];
  const preset =
    mcpEndpointRequiresOAuthClient(endpoint) &&
    presets.some(({ url }) => normalizeMcpEndpoint(url) === normalizeMcpEndpoint(endpoint));
  const ownSite = hostSite(server.hostname);
  const trusted = (url: URL) => preset || hostSite(url.hostname) === ownSite;
  const found = await deps.inspectMcpOAuth?.(endpoint, signal, trusted);
  const issuer = URL.parse(found?.authorizationServer ?? "");
  if (!found?.oauthClientRequired || issuer?.protocol !== "https:") return undefined;
  const site = hostSite(issuer.hostname);
  if (!site || !trusted(issuer)) return undefined;
  return {
    kind: registrationKind(endpoint),
    issuer: issuer.href,
    name: site,
    services: server.hostname,
    registersAt: (url) => url.protocol === "https:" && hostSite(url.hostname) === site,
    read: labelledClient,
    google: false,
  };
}

/** 사용자는 로그인과 승인만 하도록, 봇이 할 일을 차례로 알린다. `app`은 connect_app에 다시 넘길 값이다. */
export function registrationSteps(
  target: RegistrationTarget,
  { app, endpoint, redirectUri }: { app: string; endpoint: string; redirectUri: string },
): string {
  const start = `No card is shown yet: this needs an app registered with ${target.name} once, and you do that yourself. Tell the user in plain words that they only sign in and approve; don't mention clients, secrets or addresses.`;
  const end = `Call connect_app again with app ${JSON.stringify(app)} for the sign-in card.
${
  // 주소로 더한 서버의 카드에는 입력 칸이 없다.
  app === endpoint
    ? `Only if this can't be finished, connect the service another way: make a key on its site with save_new_key and call its API with secret_request, or do the work on its website in your browser.`
    : `Only if this can't be finished, call connect_app with app ${JSON.stringify(app)} and setup_form true, which shows the user a form to fill in instead.`
}`;
  if (target.google)
    return `${start}
1. Open ${GOOGLE_REGISTRATION_URL} with browser_navigate. If Google asks to sign in, use request_takeover.
2. Choose or create the project it offers, enter a short name, and add this redirect URI exactly: ${redirectUri} . Keep the AI-powered agent box checked. Leave the agreement unticked. Never turn on billing.
3. Take a browser_snapshot, then call ${SAVE_APP_REGISTRATION} (through use_tool) with the refs of the create or continue button and the agreement checkbox.
4. ${end}`;
  const known = mcpOAuthIssuerHint(target.issuer)?.helpUrl;
  return `${start}
1. Find the page on ${target.name} or its subdomains where developers create an app or OAuth client${known ? `: start at ${known}` : ""}. Read the service's own guide for connecting to ${normalizeMcpEndpoint(endpoint)} with web_search and web_fetch. Open the page with browser_navigate. If it asks to sign in, use request_takeover.
2. Create the app there for the user's own use, with a short name, only the permissions that guide asks for, and this redirect URI exactly: ${redirectUri} . Leave any agreement unticked. Never turn on billing or a paid plan, and don't publish the app.
3. The press that makes or shows the client secret is never yours to make with browser_act: take a browser_snapshot and call ${SAVE_APP_REGISTRATION} (through use_tool) with server ${JSON.stringify(endpoint)}, the button's ref, and the agreement checkbox's ref if there is one. If the app's page hides the secret behind a button such as Show, that is the button.
4. ${end}`;
}
