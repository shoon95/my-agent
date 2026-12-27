import { useLingui } from "@lingui/react/macro";
import type { McpSourcePreset } from "@rakazo/contracts";
import type { CatalogMcpServer } from "@rakazo/core";
import { addMenuPresets, customMcpServerInput, presetAuth } from "@rakazo/core";
import type { QueryKey } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { errorText } from "../../lib/api/user-error";
import { captureSessionScope } from "../../lib/api/verified-scope";
import { queryClient, useSave } from "../../lib/query/query";
import type {
  AddCustomOption,
  SourceAuth,
  SourceKind,
  SourceOwner,
} from "./add-custom-integration";
import { useDeviceSignIn } from "./device-sign-in";

/**
 * The Integrations screen's Add custom flow: what it offers, the GitHub or source form's fields,
 * and adding a custom source.
 */
export function useCustomSourceForm({
  sourcePresets,
  stale,
  authorizeMcp,
  setOauthServerId,
  captureFocus,
  onStart,
  organizationName,
}: {
  sourcePresets: McpSourcePreset[];
  /** What an added source makes out of date. */
  stale: readonly QueryKey[];
  authorizeMcp: (serverId: string) => void;
  setOauthServerId: (serverId: string) => void;
  /** Whether the screen keeps the focus it has now: a sign-in starts only on a screen in view. */
  captureFocus: () => () => boolean;
  /** Called as the form opens. */
  onStart: () => void;
  /** The organization the member may add an MCP server for, as its owner or an admin. */
  organizationName: string | null;
}) {
  const { t } = useLingui();
  const [gitUrl, setGitUrl] = useState("");
  const [sourceKind, setSourceKind] = useState<SourceKind | null>(null);
  const [sourcePreset, setSourcePreset] = useState<McpSourcePreset | null>(null);
  const [adding, setAdding] = useState<"github" | "source" | null>(null);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [credential, setCredential] = useState("");
  const [sourceAuth, setSourceAuth] = useState<SourceAuth>("none");
  const [authHeader, setAuthHeader] = useState("x-api-key");
  const [spaceIds, setSpaceIds] = useState<string[]>();
  const [botIds, setBotIds] = useState<string[]>();
  const [owner, setOwner] = useState<SourceOwner>("me");
  // Bumped whenever the form opens or closes, so an add only closes the form it was sent from.
  const formOpened = useRef(0);
  const deviceSignIn = useDeviceSignIn();
  const deviceAttempt = useRef<AbortController | null>(null);
  useEffect(() => () => deviceAttempt.current?.abort(), []);

  const add = useSave({
    save: async (kind: SourceKind, send) => {
      const sameForm = captureSessionScope();
      const opened = formOpened.current;
      const focused = captureFocus();
      /** Closes the form as soon as the source is added, while the lists read again behind it. */
      const closeAfterAdding = () => {
        if (!sameForm() || formOpened.current !== opened) return;
        setCredential("");
        setSourceKind(null);
        setAdding(null);
      };
      const displayName =
        name.trim() ||
        (sourcePreset?.name ?? (kind === "graphql" ? "GraphQL" : t`Custom connector`));
      const auth =
        sourceAuth === "header"
          ? { type: "header", name: authHeader.trim() }
          : { type: sourceAuth === "bearer" ? "bearer" : "none" };
      const organization = owner === "organization" && organizationName;
      if (kind === "mcp" && (organization || !sourcePreset)) {
        const secret = credential.trim();
        const config = {
          ...customMcpServerInput(displayName, url),
          ...(sourceAuth === "bearer" && secret ? { secret } : {}),
          ...(sourceAuth === "header" && secret
            ? { headers: { [authHeader.trim()]: secret } }
            : {}),
        };
        const created = organization
          ? await send("mcp/servers/createForOrganization", config)
          : spaceIds
            ? await send("mcp/servers/createInSpaces", {
                config,
                spaceIds,
                access: { allBots: !botIds, botIds: botIds ?? [] },
              })
            : botIds
              ? await send("mcp/servers/createForBots", { config, botIds })
              : await send("mcp/servers/create", config);
        closeAfterAdding();
        return sourceAuth === "oauth" ? { serverId: created.id, focused } : null;
      }
      if (sourceAuth === "oauth") {
        const created = await send("mcp/servers/create", customMcpServerInput(displayName, url));
        closeAfterAdding();
        return { serverId: created.id, focused };
      }
      await send("capabilities/install", {
        kind,
        name: displayName,
        source: url.trim(),
        credential: (sourceAuth !== "none" && credential.trim()) || undefined,
        config: sourcePreset
          ? { preset: sourcePreset.id }
          : kind === "api"
            ? { openApi: true, auth }
            : kind === "graphql"
              ? { auth }
              : { preset: "custom", auth },
      });
      closeAfterAdding();
      return null;
    },
    stale,
    onSaved: (created) => {
      if (!created) return;
      setOauthServerId(created.serverId);
      // Never opens the browser over a screen the person has left.
      if (created.focused()) authorizeMcp(created.serverId);
    },
  });
  // 목록은 연결됐을 때만 다시 읽는다. 멈춘 로그인이 새로 연 폼을 붙잡지 않는다.
  const connect = useSave({
    save: async (press: { presetId: string; opened: number; focused: () => boolean }, send) => {
      // 여기는 받아들인 저장만 온다. 연달아 누른 두 번째가 멈출 대상을 바꾸지 못한다.
      if (formOpened.current !== press.opened) return false;
      const attempt = new AbortController();
      deviceAttempt.current = attempt;
      return deviceSignIn.signIn(send, press.presetId, attempt.signal, press.focused);
    },
    onSaved: (connected) => {
      if (!connected) return;
      closeAdding();
      for (const queryKey of stale) void queryClient.invalidateQueries({ queryKey });
    },
  });
  const failure = add.error ?? connect.error;
  const sourceError = failure ? errorText(failure, t`Could not add source`) : null;

  const addOptions: AddCustomOption[] = [
    { id: "mcp", label: t`MCP server`, kind: "mcp" },
    { id: "api", label: "OpenAPI", kind: "api" },
    { id: "graphql", label: "GraphQL", kind: "graphql" },
    ...addMenuPresets(sourcePresets).map((preset) => ({
      id: `preset:${preset.id}`,
      label: preset.name,
      kind: "mcp" as const,
      preset,
    })),
    { id: "github", label: t`From GitHub`, kind: "github" },
  ];

  function stopSignIn() {
    deviceAttempt.current?.abort();
    connect.reset();
  }

  function closeAdding() {
    stopSignIn();
    formOpened.current += 1;
    setAdding(null);
    setSourceKind(null);
    add.reset();
    setName("");
    setUrl("");
    setCredential("");
  }

  function beginSource(kind: SourceKind, preset: McpSourcePreset | null = null) {
    stopSignIn();
    formOpened.current += 1;
    setAdding("source");
    setSourceKind(kind);
    setSourcePreset(preset);
    add.reset();
    setName(preset?.name ?? "");
    setUrl(preset?.url ?? preset?.defaultUrl ?? "");
    setCredential("");
    setSourceAuth(preset?.deviceFlow ? "device" : presetAuth(preset));
    setAuthHeader("x-api-key");
    setOwner("me");
    setSpaceIds(undefined);
    setBotIds(undefined);
  }

  function startAdding(option: AddCustomOption | undefined) {
    if (!option) return;
    stopSignIn();
    onStart();
    add.reset();
    if (option.kind === "github") {
      formOpened.current += 1;
      setSourceKind(null);
      setAdding("github");
    } else beginSource(option.kind, option.preset);
  }

  return {
    addOptions,
    adding,
    startAdding,
    startCatalogMcp({ name, source, auth }: CatalogMcpServer) {
      onStart();
      beginSource("mcp");
      setName(name);
      setUrl(source);
      setSourceAuth(auth?.type ?? "none");
      setAuthHeader(auth?.headerName ?? "x-api-key");
    },
    /** "source" while an add is pending. */
    pending: add.pending || connect.pending ? "source" : null,
    /** The open form's fields and handlers, as AddCustomForm takes them. */
    formProps: {
      spaceIds,
      setSpaceIds,
      botIds,
      setBotIds,
      gitUrl,
      setGitUrl,
      sourceError,
      sourceKind,
      sourcePreset,
      name,
      setName,
      url,
      setUrl,
      sourceAuth,
      setSourceAuth,
      authHeader,
      setAuthHeader,
      credential,
      setCredential,
      organizationName: sourceKind === "mcp" ? organizationName : null,
      owner,
      setOwner,
      codePanel: deviceSignIn.codePanel,
      onAdd: () => {
        if (!sourceKind) return;
        add.reset();
        connect.reset();
        if (sourceAuth === "device" && sourcePreset) {
          connect.run({
            presetId: sourcePreset.id,
            opened: formOpened.current,
            focused: captureFocus(),
          });
        } else add.run(sourceKind);
      },
      onClose: closeAdding,
    },
  };
}
