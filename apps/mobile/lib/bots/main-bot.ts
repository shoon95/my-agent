import { mainBot } from "@rakazo/core";
import { selectedSpaceId } from "../api/api";
import { accountRpcQuery, rpcQuery } from "../query/query";
import { useScreenQuery } from "../query/screen-query";

/**
 * The bot that reads the person's mail and schedule: the one they chose in any of their Spaces, or
 * else the Chief of a Space nobody else is in, the open one first.
 */
export function useMainBot() {
  const me = useScreenQuery(accountRpcQuery("me")).data;
  const spaces = useScreenQuery(rpcQuery("spaces/list"));
  const here = selectedSpaceId() ?? me?.spaceId;
  const bots = spaces.data?.spaces
    .filter((space) => me?.mainBotId || !space.shared)
    .sort((a, b) => Number(b.id === here) - Number(a.id === here))
    .flatMap((space) => space.bots);
  return { me, spaces, main: me && bots && mainBot(bots, me.mainBotId) };
}
