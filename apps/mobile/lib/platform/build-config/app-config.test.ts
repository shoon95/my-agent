// My Agent에서 개인용 알림 경로 회귀 검사를 추가했습니다.
import type { ConfigContext, ExpoConfig } from "expo/config";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import appConfig from "../../../app.config";

const certificate = vi.hoisted(() => ({ present: true }));
vi.mock("node:fs", async (original) => ({
  ...(await original<typeof import("node:fs")>()),
  existsSync: () => certificate.present,
}));

beforeEach(() => {
  vi.stubEnv("EAS_BUILD_PROFILE", "production");
  vi.stubEnv("CONFIGURATION", undefined);
  vi.stubEnv("PLATFORM_NAME", undefined);
  vi.stubEnv("EXPO_PUBLIC_API_URL", "https://app.example.com");
  vi.stubEnv("RAKAZO_IOS_BUNDLE_ID", undefined);
  vi.stubEnv("RAKAZO_APPLE_TEAM_ID", undefined);
  vi.stubEnv("RAKAZO_EXPO_PROJECT_ID", undefined);
  vi.stubEnv("RAKAZO_EXPO_OWNER", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const config: ExpoConfig = {
  name: "Example",
  slug: "example",
  android: { package: "com.example.app", permissions: ["POST_NOTIFICATIONS"] },
  ios: { bundleIdentifier: "com.example.app" },
  extra: { example: true },
};

function context(config: ExpoConfig): ConfigContext {
  return { config, projectRoot: "/project", staticConfigPath: null, packageJsonPath: null };
}

const passkeys = {
  ios: { ...config.ios, associatedDomains: ["webcredentials:app.example.com"] },
  extra: { ...config.extra, passkeyRpIds: ["app.example.com"] },
};

describe("mobile app config", () => {
  it("개인용 앱에서 알림의 개인·그룹 대화와 인증 콜백을 연다", () => {
    vi.stubEnv("MOA_PERSONAL", "1");
    const personal = appConfig(context(config));
    expect(personal.scheme).toBe("shoonagent");
    expect(personal.android?.intentFilters).toContainEqual({
      action: "VIEW",
      category: ["DEFAULT", "BROWSABLE"],
      data: ["mcp-oauth", "thread", "group-thread"].map((host) => ({ scheme: "rakazo", host })),
    });
    expect(config.android).not.toHaveProperty("intentFilters");
  });

  it("건강 기록은 개인용 앱에서만 읽겠다고 적는다", () => {
    const plugin = "./plugins/with-health-records";
    expect(appConfig(context(config)).plugins ?? []).not.toContain(plugin);
    vi.stubEnv("MOA_PERSONAL", "1");
    expect(appConfig(context(config)).plugins).toContain(plugin);
  });

  it("개인용 앱은 집 서버에서 우리 서명이 있는 새 화면만 받는다", () => {
    vi.stubEnv("MOA_PERSONAL", "1");
    expect(appConfig(context(config)).updates).toEqual({ enabled: false });
    vi.stubEnv("RAKAZO_IOS_BUNDLE_ID", "com.example.own");
    const personal = appConfig(context({ ...config, runtimeVersion: "1" }));
    expect(personal.runtimeVersion).toEqual({ policy: "fingerprint" });
    expect(personal.updates).toEqual({
      enabled: true,
      url: "https://app.example.com/app-update",
      fallbackToCacheTimeout: 0,
      codeSigningCertificate: "./personal-update-cert.pem",
      codeSigningMetadata: { keyid: "main", alg: "rsa-v1_5-sha256" },
    });
    // 서명을 확인할 수 없으면 아무것도 받지 않는다.
    certificate.present = false;
    try {
      expect(appConfig(context(config)).updates).toEqual({ enabled: false });
    } finally {
      certificate.present = true;
    }
  });

  it("loads the Firebase file path while preserving the existing config", () => {
    vi.stubEnv("GOOGLE_SERVICES_JSON", "/build/google-services.json");

    expect(appConfig(context(config))).toEqual({
      ...config,
      ...passkeys,
      android: { ...config.android, googleServicesFile: "/build/google-services.json" },
    });
    expect(config.android).not.toHaveProperty("googleServicesFile");
  });

  it("leaves the config unchanged when no variable applies", () => {
    vi.stubEnv("EAS_BUILD_PROFILE", "development");
    vi.stubEnv("EXPO_PUBLIC_API_URL", undefined);
    vi.stubEnv("GOOGLE_SERVICES_JSON", undefined);
    const existing = {
      ...config,
      android: { ...config.android, googleServicesFile: "./custom-google-services.json" },
    };

    expect(appConfig(context(existing))).toBe(existing);
    expect(appConfig(context(config))).toBe(config);
  });

  it("adds Android config when none exists", () => {
    vi.stubEnv("GOOGLE_SERVICES_JSON", "/build/google-services.json");
    const { android: _android, ...withoutAndroid } = config;

    expect(appConfig(context(withoutAndroid))).toEqual({
      ...withoutAndroid,
      ...passkeys,
      android: { googleServicesFile: "/build/google-services.json" },
    });
  });

  it("associates the default server's domain for passkeys and keeps other domains", () => {
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://App.Example.com:8443/api");
    const existing = { ...config, ios: { ...config.ios, associatedDomains: ["applinks:x.test"] } };

    expect(appConfig(context(existing))).toEqual({
      ...config,
      ios: {
        ...config.ios,
        associatedDomains: ["applinks:x.test", "webcredentials:app.example.com"],
      },
      extra: { ...config.extra, passkeyRpIds: ["app.example.com"] },
    });
  });

  it("asks a development build to fetch the association itself in developer mode", () => {
    vi.stubEnv("EAS_BUILD_PROFILE", "development");
    vi.stubEnv("RAKAZO_PASSKEY_DEVELOPER_MODE", "1");

    expect(appConfig(context(config))).toEqual({
      ...config,
      ios: { ...config.ios, associatedDomains: ["webcredentials:app.example.com?mode=developer"] },
      extra: { ...config.extra, passkeyRpIds: ["app.example.com"] },
    });
  });

  it.each([
    "http://app.example.com",
    "https://localhost:3100",
    "https://192.168.1.20",
    "https://[::1]",
    "not a url",
  ])("skips passkey domains for %s", (url) => {
    vi.stubEnv("EAS_BUILD_PROFILE", "development");
    vi.stubEnv("EXPO_PUBLIC_API_URL", url);
    vi.stubEnv("GOOGLE_SERVICES_JSON", undefined);

    expect(appConfig(context(config))).toBe(config);
  });

  it("moves iOS bundle ID, team ID, share app group, and EAS extensions, and detaches upstream Expo defaults when no project ID is given", () => {
    vi.stubEnv("RAKAZO_IOS_BUNDLE_ID", "com.example.rakazo");
    vi.stubEnv("RAKAZO_APPLE_TEAM_ID", "TEAM123456");
    const upstream: ExpoConfig = {
      ...config,
      owner: "upstream",
      ios: { bundleIdentifier: "com.rakazo.app", supportsTablet: true },
      plugins: [
        "expo-router",
        [
          "expo-sharing",
          {
            ios: { enabled: true, appGroupId: "group.com.rakazo.app" },
            android: { enabled: true },
          },
        ],
      ],
      extra: {
        ...config.extra,
        eas: {
          projectId: "upstream-project",
          build: {
            experimental: {
              ios: {
                appExtensions: [
                  {
                    targetName: "RakazoWidgets",
                    bundleIdentifier: "com.rakazo.app.widgets",
                  },
                  {
                    targetName: "expo-sharing-extension",
                    bundleIdentifier: "com.rakazo.app.expo-sharing-extension",
                    entitlements: {
                      "com.apple.security.application-groups": ["group.com.rakazo.app"],
                    },
                  },
                  {
                    targetName: "OtherExt",
                    bundleIdentifier: "org.other.ext",
                    entitlements: {
                      "com.apple.security.application-groups": ["group.org.other"],
                    },
                  },
                ],
              },
            },
          },
        },
      },
      updates: { url: "https://u.expo.dev/upstream-project", fallbackToCacheTimeout: 0 },
    };

    const actual = appConfig(context(upstream));
    expect(actual).toEqual({
      name: upstream.name,
      slug: upstream.slug,
      android: upstream.android,
      ios: {
        bundleIdentifier: "com.example.rakazo",
        supportsTablet: true,
        appleTeamId: "TEAM123456",
        associatedDomains: ["webcredentials:app.example.com"],
      },
      plugins: [
        "expo-router",
        [
          "expo-sharing",
          {
            ios: { enabled: true, appGroupId: "group.com.example.rakazo" },
            android: { enabled: true },
          },
        ],
      ],
      extra: {
        ...passkeys.extra,
        iosAppGroup: "group.com.example.rakazo",
        eas: {
          build: {
            experimental: {
              ios: {
                appExtensions: [
                  {
                    targetName: "RakazoWidgets",
                    bundleIdentifier: "com.example.rakazo.widgets",
                  },
                  {
                    targetName: "expo-sharing-extension",
                    bundleIdentifier: "com.example.rakazo.expo-sharing-extension",
                    entitlements: {
                      "com.apple.security.application-groups": ["group.com.example.rakazo"],
                    },
                  },
                  {
                    targetName: "OtherExt",
                    bundleIdentifier: "org.other.ext",
                    entitlements: {
                      "com.apple.security.application-groups": ["group.org.other"],
                    },
                  },
                ],
              },
            },
          },
        },
      },
      updates: { enabled: false, fallbackToCacheTimeout: 0 },
    });
    expect(actual).not.toHaveProperty("owner");
    expect(upstream.ios?.bundleIdentifier).toBe("com.rakazo.app");
  });

  it("points push tokens and OTA updates at a self-built app's own Expo project", () => {
    vi.stubEnv("RAKAZO_EXPO_PROJECT_ID", "own-project");
    vi.stubEnv("RAKAZO_EXPO_OWNER", "own-owner");
    const upstream: ExpoConfig = {
      ...config,
      owner: "upstream",
      extra: { ...config.extra, eas: { projectId: "upstream-project", build: { keep: true } } },
      updates: { url: "https://u.expo.dev/upstream-project", fallbackToCacheTimeout: 0 },
    };

    expect(appConfig(context(upstream))).toEqual({
      ...upstream,
      ...passkeys,
      owner: "own-owner",
      extra: {
        ...passkeys.extra,
        eas: { projectId: "own-project", build: { keep: true } },
      },
      updates: { url: "https://u.expo.dev/own-project", fallbackToCacheTimeout: 0 },
    });
  });

  it("drops upstream owner when RAKAZO_EXPO_PROJECT_ID is set without RAKAZO_EXPO_OWNER", () => {
    vi.stubEnv("RAKAZO_EXPO_PROJECT_ID", "own-project");
    const upstream: ExpoConfig = {
      ...config,
      owner: "upstream",
      extra: { ...config.extra, eas: { projectId: "upstream-project" } },
      updates: { url: "https://u.expo.dev/upstream-project" },
    };

    const actual = appConfig(context(upstream));
    expect(actual).toEqual({
      name: upstream.name,
      slug: upstream.slug,
      android: upstream.android,
      ...passkeys,
      extra: {
        ...passkeys.extra,
        eas: { projectId: "own-project" },
      },
      updates: { url: "https://u.expo.dev/own-project" },
    });
    expect(actual).not.toHaveProperty("owner");
  });

  it("combines self-signed iOS bundle and Expo project overrides without clobbering EAS config", () => {
    vi.stubEnv("RAKAZO_IOS_BUNDLE_ID", "com.example.rakazo");
    vi.stubEnv("RAKAZO_EXPO_PROJECT_ID", "own-project");
    const upstream: ExpoConfig = {
      ...config,
      owner: "upstream",
      ios: { bundleIdentifier: "com.rakazo.app" },
      extra: {
        ...config.extra,
        eas: {
          projectId: "upstream-project",
          build: {
            experimental: {
              ios: {
                appExtensions: [
                  {
                    targetName: "AgentNotifications",
                    bundleIdentifier: "com.rakazo.app.notifications",
                  },
                ],
              },
            },
          },
        },
      },
      updates: { url: "https://u.expo.dev/upstream-project" },
    };

    const actual = appConfig(context(upstream));
    expect(actual).toEqual({
      name: upstream.name,
      slug: upstream.slug,
      android: upstream.android,
      ios: {
        bundleIdentifier: "com.example.rakazo",
        associatedDomains: ["webcredentials:app.example.com"],
      },
      extra: {
        ...passkeys.extra,
        iosAppGroup: "group.com.example.rakazo",
        eas: {
          projectId: "own-project",
          build: {
            experimental: {
              ios: {
                appExtensions: [
                  {
                    targetName: "AgentNotifications",
                    bundleIdentifier: "com.example.rakazo.notifications",
                  },
                ],
              },
            },
          },
        },
      },
      updates: { url: "https://u.expo.dev/own-project" },
    });
    expect(actual).not.toHaveProperty("owner");
  });

  it("rejects malformed bundle IDs, team IDs, and Expo project IDs", () => {
    vi.stubEnv("RAKAZO_IOS_BUNDLE_ID", "not a bundle id");
    expect(() => appConfig(context(config))).toThrow(
      "RAKAZO_IOS_BUNDLE_ID must be a reverse-DNS bundle identifier.",
    );

    vi.stubEnv("RAKAZO_IOS_BUNDLE_ID", undefined);
    vi.stubEnv("RAKAZO_APPLE_TEAM_ID", "Team (ABC123)");
    expect(() => appConfig(context(config))).toThrow(
      "RAKAZO_APPLE_TEAM_ID must be a 10-character Apple Developer Team ID.",
    );

    vi.stubEnv("RAKAZO_APPLE_TEAM_ID", undefined);
    vi.stubEnv("RAKAZO_EXPO_PROJECT_ID", "https://u.expo.dev/abc");
    expect(() => appConfig(context(config))).toThrow(
      "RAKAZO_EXPO_PROJECT_ID must be an Expo project ID.",
    );
  });

  describe("physical-device API URL guard", () => {
    it.each([
      {
        label: "EAS production environment",
        env: { EAS_BUILD_PROFILE: "production" },
      },
      {
        label: "EAS preview environment",
        env: { EAS_BUILD_PROFILE: "preview" },
      },
      {
        label: "EAS android-apk environment",
        env: { EAS_BUILD_PROFILE: "android-apk" },
      },
      {
        label: "EAS diagnostic environment",
        env: { EAS_BUILD_PROFILE: "diagnostic" },
      },
      {
        label: "Xcode iOS device Release build",
        env: { EAS_BUILD_PROFILE: undefined, CONFIGURATION: "Release", PLATFORM_NAME: "iphoneos" },
      },
    ])("requires a reachable https:// API URL for $label", ({ label, env }) => {
      for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);

      vi.stubEnv("EXPO_PUBLIC_API_URL", undefined);
      expect(() => appConfig(context(config))).toThrow(label);

      vi.stubEnv("EXPO_PUBLIC_API_URL", "http://127.0.0.1:3100");
      expect(() => appConfig(context(config))).toThrow("must use HTTPS");

      vi.stubEnv("EXPO_PUBLIC_API_URL", "https:app.example.com");
      expect(() => appConfig(context(config))).toThrow("must be a valid https:// URL.");

      vi.stubEnv("EXPO_PUBLIC_API_URL", "https://localhost:3100");
      expect(() => appConfig(context(config))).toThrow("localhost or a loopback address");

      vi.stubEnv("EXPO_PUBLIC_API_URL", "https://app.example.com");
      expect(() => appConfig(context(config))).not.toThrow();
    });

    it.each([
      "https://localhost",
      "https://localhost:3100",
      "https://localhost.",
      "https://api.localhost:3100",
      "https://127.0.0.1:3100",
      "https://127.0.0.2",
      "https://[::1]:3100",
      "https://[::ffff:127.0.0.1]",
      "https://0.0.0.0:3100",
      "https://[::]:3100",
      "https://[::ffff:0.0.0.0]",
    ])("rejects loopback API URL %s for device builds", (url) => {
      vi.stubEnv("EXPO_PUBLIC_API_URL", url);
      expect(() => appConfig(context(config))).toThrow("localhost or a loopback address");
    });

    it.each([
      "https:app.example.com",
      "https:/app.example.com",
      "https:///app.example.com",
      "https:\\\\app.example.com",
      " https://app.example.com ",
    ])("rejects non-explicit HTTPS URL spelling %s", (url) => {
      vi.stubEnv("EXPO_PUBLIC_API_URL", url);
      expect(() => appConfig(context(config))).toThrow("must be a valid https:// URL.");
    });

    it("allows Release iOS Simulator and Debug builds without a remote HTTPS API URL", () => {
      vi.stubEnv("EAS_BUILD_PROFILE", undefined);
      vi.stubEnv("GOOGLE_SERVICES_JSON", undefined);

      // Unsigned iOS Simulator CI builds Release with no API URL.
      vi.stubEnv("CONFIGURATION", "Release");
      vi.stubEnv("PLATFORM_NAME", "iphonesimulator");
      vi.stubEnv("EXPO_PUBLIC_API_URL", undefined);
      expect(appConfig(context(config))).toBe(config);

      // Local Release simulator benchmarks target a loopback HTTP API.
      vi.stubEnv("EXPO_PUBLIC_API_URL", "http://127.0.0.1:3120");
      expect(appConfig(context(config))).toBe(config);

      // Debug builds on physical devices remain open for local development.
      vi.stubEnv("CONFIGURATION", "Debug");
      vi.stubEnv("PLATFORM_NAME", "iphoneos");
      vi.stubEnv("EXPO_PUBLIC_API_URL", undefined);
      expect(appConfig(context(config))).toBe(config);
    });
  });
});
