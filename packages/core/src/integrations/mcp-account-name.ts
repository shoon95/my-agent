import { mcpPresetForEndpoint } from "./mcp-source-presets.js";

type NamedServer = { name: string; endpoint?: string | null };

/**
 * 같은 서비스의 계정을 구분하려고 사람이 붙인 이름. "Gmail (회사)"는 "회사"이고, 이름을 통째로
 * 바꿨으면 그 이름이다. 서비스 이름뿐이거나 모르는 주소면 null이다.
 */
export function mcpAccountLabel({ name, endpoint }: NamedServer): string | null {
  const service = mcpPresetForEndpoint(endpoint)?.name;
  if (!service || name === service) return null;
  const named = name.startsWith(`${service} (`) && name.endsWith(")");
  return (named ? name.slice(service.length + 2, -1).trim() : name) || null;
}

/** `server`와 같은 주소에 `label`로 더한 계정의 이름. 먼저 있던 계정의 이름은 물려받지 않는다. */
export function mcpAccountName(server: NamedServer, label: string): string {
  const base =
    mcpAccountLabel(server) === null ? server.name : mcpPresetForEndpoint(server.endpoint)!.name;
  return `${base.slice(0, 117 - label.length).trim()} (${label})`;
}
