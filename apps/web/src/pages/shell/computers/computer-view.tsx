import { Trans } from "@lingui/react/macro";
import { Spinner } from "@rakazo/ui-web";
import type { ScreenPending } from "./use-computer";

export function DesktopKindEmptyState({ className }: { className?: string }) {
  return (
    <div className={className}>
      <Trans>
        This bot runs on this computer, not a Linux desktop. Shell and files use your home folder.
      </Trans>
    </div>
  );
}

/** Covers a screen that is still black, so a slow link never looks like a broken one. */
export function ScreenPendingNotice({ pending }: { pending: ScreenPending | null | undefined }) {
  if (!pending) return null;
  return (
    <div
      role="status"
      className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background px-6 text-center text-body text-muted-foreground"
    >
      <Spinner aria-hidden className="size-5 motion-reduce:animate-none" />
      <p>
        {pending === "slow" ? (
          <Trans>The connection is slow. The screen will open in a moment.</Trans>
        ) : (
          <Trans>Connecting to the screen…</Trans>
        )}
      </p>
    </div>
  );
}
