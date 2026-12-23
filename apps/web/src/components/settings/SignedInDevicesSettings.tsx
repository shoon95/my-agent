import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { endSignedInDevices, listSignedInDevices } from "../../lib/auth/signed-in-devices";
import { formatRelativeTime } from "../../lib/locale/relative-time";
import { useQueryUserId, useSave } from "../../lib/query/query";
import { ConfirmDialog } from "../ConfirmDialog";
import { Notice } from "../Notice";
import { SettingsGroup, SettingsRow } from "./SettingsRows";

/** Where the person is signed in, so a lost phone can be signed out without a new password. */
export function SignedInDevicesSettings() {
  const { t } = useLingui();
  const userId = useQueryUserId();
  const queryKey = [`user:${userId ?? ""}`, "signedInDevices"];
  const read = useQuery({ queryKey, queryFn: listSignedInDevices });
  /** What the person is asked before signing out one device, or every other one. */
  const [ending, setEnding] = useState<{ question: string; sessionId?: string } | null>(null);
  const end = useSave({
    save: (sessionId: string | undefined) => endSignedInDevices(sessionId),
    stale: [queryKey],
    onSaved: () => setEnding(null),
  });
  if (read.isPending) return null;
  const devices = read.data ?? [];

  return (
    <SettingsGroup title={<Trans>Signed-in devices</Trans>} data-testid="signed-in-devices">
      {read.isError && !read.data ? (
        <div className="px-4 py-3">
          <Notice tone="error">
            <Trans>Could not load</Trans>
            <Button
              variant="secondary"
              size="xs"
              className="ms-2"
              disabled={read.isFetching}
              onClick={() => void read.refetch()}
            >
              <Trans>Retry</Trans>
            </Button>
          </Notice>
        </div>
      ) : null}
      {devices.map(({ sessionId, name, lastUsedAt, current }) => {
        const title = name ?? t`Unknown device`;
        return (
          <SettingsRow
            key={sessionId}
            label={<span className="break-words">{title}</span>}
            description={
              current ? (
                <Trans>This device</Trans>
              ) : (
                <Trans>Used {formatRelativeTime(lastUsedAt)}</Trans>
              )
            }
            control={
              current ? null : (
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label={t`Sign out ${title}`}
                  onClick={() => setEnding({ question: t`Sign out ${title}?`, sessionId })}
                >
                  <Trans>Sign out</Trans>
                </Button>
              )
            }
          />
        );
      })}
      {devices.length > 2 ? (
        <SettingsRow
          label={<Trans>Sign out of all other devices</Trans>}
          control={
            <Button
              variant="secondary"
              size="sm"
              aria-label={t`Sign out of all other devices`}
              onClick={() => setEnding({ question: t`Sign out of all other devices?` })}
            >
              <Trans>Sign out</Trans>
            </Button>
          }
        />
      ) : null}
      {ending ? (
        <ConfirmDialog
          title={ending.question}
          onCancel={() => {
            end.reset();
            setEnding(null);
          }}
          busy={end.pending}
          error={end.error ? t`Could not sign out` : null}
          confirmLabel={<Trans>Sign out</Trans>}
          onConfirm={() => end.run(ending.sessionId)}
        />
      ) : null}
    </SettingsGroup>
  );
}
