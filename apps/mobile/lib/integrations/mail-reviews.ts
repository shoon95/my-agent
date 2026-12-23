import type { Routine } from "@rakazo/contracts";
import { ROUTINE_MENTION_BATCH_MAX } from "@rakazo/contracts";
import { useQueries } from "@tanstack/react-query";
import { useFocusEffect } from "expo-router";
import { useCallback } from "react";
import { queryClient, refreshRpcQueries, rpcQuery } from "../query/query";
import { useScreenQuery } from "../query/screen-query";

export const mailReviewName = "메일과 일정 미리 챙기기";

/** The person's own check, beside which another member's may run. An older server names nobody. */
export const isMyMailReview = ({
  name,
  runsAs,
  editable,
}: Pick<Routine, "name" | "runsAs" | "editable">) =>
  name === mailReviewName && (runsAs === undefined ? editable !== false : !!runsAs?.isViewer);

/** The bots in any Space that run the person's check now. `ready` once every Space answered. */
export function useRunningMailReviews() {
  const spaces = useScreenQuery(rpcQuery("spaces/list"));
  // Nothing runs in a paused Space, and it refuses its members' reads.
  const open = spaces.data?.spaces.filter((space) => !space.paused) ?? [];
  const batches = open.flatMap(({ id: spaceId, bots }) =>
    Array.from({ length: Math.ceil(bots.length / ROUTINE_MENTION_BATCH_MAX) }, (_, page) => ({
      spaceId,
      bots: bots.slice(page * ROUTINE_MENTION_BATCH_MAX, (page + 1) * ROUTINE_MENTION_BATCH_MAX),
    })),
  );
  const reads = useQueries(
    {
      queries: batches.map(({ spaceId, bots }) =>
        rpcQuery("routines/listForMentions", { botIds: bots.map((bot) => bot.id) }, spaceId),
      ),
    },
    queryClient,
  );
  useFocusEffect(useCallback(() => void refreshRpcQueries("routines/listForMentions"), []));
  const running = new Set(
    reads.flatMap((read) =>
      (read.data ?? [])
        .filter((bot) => bot.routines.some((routine) => routine.active && isMyMailReview(routine)))
        .map((bot) => bot.botId),
    ),
  );
  return {
    running: open.flatMap((space) => space.bots.filter((bot) => running.has(bot.id))),
    ready: spaces.isSuccess && reads.every((read) => read.isSuccess && !read.isFetching),
    failed: spaces.isError || reads.some((read) => read.isError),
  };
}
