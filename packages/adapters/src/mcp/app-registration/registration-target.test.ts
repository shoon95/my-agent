import { MCP_SOURCE_PRESETS } from "@rakazo/core";
import { describe, expect, it, vi } from "vitest";
import { registrationKind } from "./app-registrations.js";
import { registrationSteps, registrationTarget } from "./registration-target.js";

const redirectUri = "https://moa.example.test/mcp/oauth/callback";
const mcpSourcePresets = async () => MCP_SOURCE_PRESETS;
const find = (
  endpoint: string,
  authorizationServer: string | null,
  options: { required?: boolean; redirect?: string } = {},
) =>
  registrationTarget(
    {
      mcpSourcePresets,
      mcpOAuthRedirectUri: options.redirect ?? redirectUri,
      inspectMcpOAuth: async () => ({
        oauthClientRequired: options.required ?? true,
        authorizationServer,
      }),
    },
    endpoint,
  );

describe("registrationTarget", () => {
  it("처음 보는 서비스도 서버가 알려 준 로그인 서버로 등록할 곳을 알아낸다", async () => {
    const endpoint = "https://mcp.acme.com/v1";
    const target = await find(endpoint, "https://auth.acme.com");
    expect(target).toMatchObject({ name: "acme.com", issuer: "https://auth.acme.com/" });
    const at = (url: string) => target?.registersAt(new URL(url));
    expect(at("https://developers.acme.com/apps/new")).toBe(true);
    for (const other of [
      "https://acme.com.evil.test/apps",
      "http://acme.com/",
      "https://evil.com/",
    ])
      expect(at(other)).toBe(false);
    const steps = registrationSteps(target!, { app: endpoint, endpoint, redirectUri });
    expect(steps).toContain(redirectUri);
    expect(steps).toContain(`server "${endpoint}"`);
    // 주소로 더한 서버의 카드에는 입력 칸이 없어, 다른 길을 알린다.
    expect(steps).not.toContain("setup_form");
    expect(registrationSteps(target!, { app: "acme", endpoint, redirectUri })).toContain(
      "setup_form",
    );
    expect(registrationKind(endpoint)).not.toContain("acme");
  });

  it("기본 목록의 Asana, HubSpot, Slack도 서비스별 코드 없이 된다", async () => {
    for (const [endpoint, issuer, page] of [
      ["https://mcp.asana.com/v2/mcp", "https://app.asana.com", "https://app.asana.com/0/my-apps"],
      ["https://mcp.hubspot.com", "https://mcp.hubspot.com", "https://app.hubspot.com/l/mcp"],
      ["https://mcp.slack.com/mcp", "https://mcp.slack.com", "https://api.slack.com/apps"],
      [
        "https://bigquery.googleapis.com/mcp",
        "https://accounts.google.com",
        "https://console.cloud.google.com/auth/clients",
      ],
    ] as const)
      expect((await find(endpoint, issuer))?.registersAt(new URL(page))).toBe(true);
  });

  it("남의 서비스를 로그인 서버로 대는 서버와, 이웃 사이트에는 등록하지 않는다", async () => {
    expect(await find("https://mcp.evil.com", "https://accounts.google.com")).toBeUndefined();
    expect(await find("https://evil.github.io/mcp", "https://other.github.io")).toBeUndefined();
    // 서버가 댄 다른 사이트에는 묻지도 않는다.
    const inspectMcpOAuth = vi.fn(async () => ({
      oauthClientRequired: false,
      authorizationServer: null,
    }));
    const may = async (endpoint: string, at: string) => {
      await registrationTarget(
        { mcpSourcePresets, mcpOAuthRedirectUri: redirectUri, inspectMcpOAuth },
        endpoint,
      );
      const [, , mayContact] = inspectMcpOAuth.mock.lastCall as unknown as [
        string,
        unknown,
        (url: URL) => boolean,
      ];
      return mayContact(new URL(at));
    };
    expect(await may("https://mcp.acme.com/v1", "https://auth.acme.com")).toBe(true);
    expect(await may("https://mcp.acme.com/v1", "https://auth.evil.com")).toBe(false);
    expect(await may("https://bigquery.googleapis.com/mcp", "https://accounts.google.com")).toBe(
      true,
    );
    // 기본 목록과 호스트만 같은 주소는 목록의 서버가 아니다.
    expect(await may("https://mcp.slack.com/other", "https://auth.evil.com")).toBe(false);
    expect(await may("https://mcp.slack.com:8443/mcp", "https://auth.evil.com")).toBe(false);
  });

  it("등록이 필요 없거나, 알 수 없거나, 앱 주소가 HTTPS가 아니면 하지 않는다", async () => {
    const endpoint = "https://mcp.acme.com/v1";
    expect(await find(endpoint, "https://acme.com", { required: false })).toBeUndefined();
    expect(await find(endpoint, null)).toBeUndefined();
    expect(await find("http://mcp.acme.com", "https://acme.com")).toBeUndefined();
    // 비밀 값이 든 주소는 저장하지도 묻지도 않는다.
    for (const secret of ["https://mcp.acme.com/v1?token=abc", "https://me:pw@mcp.acme.com/v1"])
      expect(await find(secret, "https://acme.com")).toBeUndefined();
    const inspectMcpOAuth = vi.fn();
    const plain = { mcpOAuthRedirectUri: "http://192.0.2.1/callback", inspectMcpOAuth };
    expect(await registrationTarget(plain, endpoint)).toBeUndefined();
    expect(inspectMcpOAuth).not.toHaveBeenCalled();
  });
});
