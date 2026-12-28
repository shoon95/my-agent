import type { Group } from "@rakazo/contracts";
import { GROUP_MEMBER_MIN } from "@rakazo/contracts";

/**
 * 봇을 보관하면서 함께 열 수 없게 된 그룹. 서버는 이런 그룹을 따로 보관 표시하지 않고, 남은 봇이
 * 모자라면 보관함에만 보여 준다. 그래서 이 봇이 돌아오면 다시 열리는 그룹만 고른다.
 */
export function groupsArchivedWithBot<T extends Pick<Group, "archivedAt" | "members">>(
  botId: string,
  archived: { bots: readonly { id: string }[] | null; groups: readonly T[] | null },
): T[] {
  // 목록을 하나라도 못 읽었으면 짐작하지 않는다.
  if (!archived.bots || !archived.groups) return [];
  const archivedBots = new Set(archived.bots.map(({ id }) => id));
  return archived.groups.filter(
    ({ archivedAt, members }) =>
      archivedAt === null &&
      members.some((member) => member.botId === botId) &&
      members.filter((member) => member.botId !== botId && !archivedBots.has(member.botId))
        .length ===
        GROUP_MEMBER_MIN - 1,
  );
}
