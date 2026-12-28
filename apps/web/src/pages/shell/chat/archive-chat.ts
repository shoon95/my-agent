import { plural, t } from "@lingui/core/macro";
import { groupsArchivedWithBot } from "@rakazo/core";
import { toast } from "@rakazo/ui-web";
import type { createSpaceRpc } from "../../../lib/query/rpc";
import { errorText } from "../../../lib/query/user-error";

type Client = Pick<ReturnType<typeof createSpaceRpc>, "bots" | "groups">;
type Chat = { id: string; name: string };

/** 대화를 보관하고, 함께 보관된 그룹이 있으면 알린 뒤 되돌리게 한다. */
export async function archiveChat(
  client: Client,
  target: { bot: Chat } | { group: Chat },
  refresh: () => Promise<unknown>,
): Promise<void> {
  const bot = "bot" in target ? target.bot : null;
  const { id, name } = "bot" in target ? target.bot : target.group;
  try {
    await (bot ? client.bots.archive({ botId: id }) : client.groups.archive({ groupId: id }));
  } catch (error) {
    toast.error(errorText(error, bot ? t`Could not archive bot` : t`Could not update chat`));
    return;
  }
  // 보관은 끝났다. 목록은 다음 새로고침에 맞춰진다.
  void refresh().catch(() => undefined);
  let groups = 0;
  if (bot) {
    try {
      const [bots, archivedGroups] = await Promise.all([
        client.bots.listArchived(),
        client.groups.listArchived(),
      ]);
      groups = groupsArchivedWithBot(id, { bots, groups: archivedGroups }).length;
    } catch {
      // 그룹 수를 못 읽어도 보관은 끝났으니 안내와 되돌리기는 보여 준다.
    }
  }
  const undo = async () => {
    try {
      await (bot
        ? client.bots.restore({ botId: id })
        : client.groups.restore({ groupId: id, groupOnly: true }));
    } catch (error) {
      toast.error(errorText(error, bot ? t`Could not restore bot` : t`Could not update chat`));
      return;
    }
    try {
      await refresh();
    } catch {
      toast.error(t`Chat restored, but the list could not refresh.`);
    }
  };
  toast(t`${name} archived`, {
    description: groups
      ? t`${plural(groups, { one: "# group was archived too", other: "# groups were archived too" })}`
      : undefined,
    duration: 8_000,
    action: {
      label: t`Undo`,
      onClick: () => void undo(),
    },
  });
}
