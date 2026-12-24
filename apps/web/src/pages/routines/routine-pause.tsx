import { Trans, useLingui } from "@lingui/react/macro";
import type { Routine } from "@rakazo/contracts";
import { Button } from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Notice } from "../../components/Notice";
import { useSave, useSpaceQueries } from "../../lib/query/query";

/** The person's pause of all their routines stops only their own. */
export const pauseStops = (routine: Routine) => Boolean(routine.runsAs?.isViewer);

/** While the person's pause of all their routines lasts: until when, and a way to end it. */
export function RoutinePauseNotice({ className }: { className?: string }) {
  const { t, i18n } = useLingui();
  const queryClient = useQueryClient();
  const { getPause } = useSpaceQueries().routines;
  const { data: pause } = useQuery({
    ...getPause.queryOptions(),
    // Nothing tells the page when a pause ends on its date.
    refetchInterval: ({ state }) => (state.data?.until ? 60_000 : false),
  });
  const resume = useSave({
    save: async (_input, rpc) => {
      const saved = await rpc.routines.setPause({ paused: false });
      // The read that follows can fail, and an ended pause must not stay on the page.
      queryClient.setQueryData(getPause.queryKey(), saved);
    },
    stale: [getPause.queryKey()],
    failed: t`Could not update routine`,
  });
  if (!pause?.paused) return null;
  const time =
    pause.until &&
    new Date(pause.until).toLocaleString(i18n.locale, { dateStyle: "medium", timeStyle: "short" });
  return (
    <Notice tone="warning" className={className}>
      <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span>
          <Trans>All your routines are paused</Trans>
          {time ? <span className="block text-muted-foreground">{t`Until ${time}`}</span> : null}
        </span>
        <Button
          size="sm"
          variant="secondary"
          disabled={resume.pending}
          onClick={() => resume.run()}
        >
          <Trans>Resume</Trans>
        </Button>
      </span>
    </Notice>
  );
}
