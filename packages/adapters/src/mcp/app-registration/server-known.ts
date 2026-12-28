import { findSensitiveArgs, normalizeMcpEndpoint } from "@rakazo/core";
import { normalizedHttpUrl, urlSite } from "@rakazo/core/egress";
import { organizationPolicyForSpace } from "@rakazo/db";
import { MAX_FETCH_URL_LENGTH } from "../../approvals/approval-ask.js";
import type { RunContext } from "../../runs/assembly/run-context.js";
import { PASSED_EFFECT_STATUSES } from "../../runs/lifecycle/run-effects.js";
import { addressGiven } from "../../runs/tools/run-tools-page-images.js";

/**
 * 이 서버의 로그인 방식을 승인 없이 물어봐도 되는지. 묻기만 해도 주소가 그 사이트로 가므로 web_fetch와
 * 같은 기준을 쓴다. 기본 목록의 서버와, 이 실행에서 더하기로 승인받은 서버도 된다.
 */
export async function mayAskServer(ctx: RunContext, endpoint: string): Promise<boolean> {
  const url = normalizedHttpUrl(endpoint);
  const site = url && urlSite(url);
  if (!url || !site || url.length > MAX_FETCH_URL_LENGTH) return false;
  if (!(await organizationPolicyForSpace(ctx.deps.prisma, ctx.run.spaceId)).allowPersonalMcp)
    return false;
  const presets = (await ctx.deps.mcpSourcePresets?.()) ?? [];
  if (presets.some((preset) => normalizeMcpEndpoint(preset.url) === url)) return true;
  if (!findSensitiveArgs({ url }).length && (await addressGiven(ctx, url, site))) return true;
  const added = await ctx.deps.prisma.externalEffect.findFirst({
    where: {
      runId: ctx.runId,
      kind: "add_mcp_server",
      status: { in: PASSED_EFFECT_STATUSES },
      request: { path: ["endpoint"], equals: endpoint },
    },
    select: { id: true },
  });
  return added !== null;
}
