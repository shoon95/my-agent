import { Trans, useLingui } from "@lingui/react/macro";
import type { McpSourcePreset } from "@rakazo/contracts";
import { waitForDeviceFlow } from "@rakazo/core";
import { Button } from "@rakazo/ui-web";
import { useEffect, useRef, useState } from "react";
import { useCopyText } from "../../lib/copy-text";
import { useSpaceRpc } from "../../lib/query/space-rpc";
import { errorText } from "../../lib/query/user-error";
import { useEventListener } from "../../lib/use-event-listener";

/** 서비스의 로그인 화면을 열고, 거기에 넣을 코드를 보여 주며 승인을 기다린다. */
export function useDeviceSignIn() {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const [prompt, setPrompt] = useState<{ userCode: string; verificationUri: string } | null>(null);
  const [copied, copyCode] = useCopyText();
  const readOnReturn = useRef<(() => void) | null>(null);
  useEventListener(window, "focus", () => readOnReturn.current?.());

  /** 연결되면 true, 화면을 떠나 멈추면 false. 만료되거나 거절하면 던진다. */
  async function signIn(presetId: string, signal: AbortSignal): Promise<boolean> {
    const started = await rpc.capabilities.deviceFlow.begin({ presetId }, { signal });
    if (signal.aborted) return false;
    setPrompt({ userCode: started.userCode, verificationUri: started.verificationUri });
    copyCode(started.userCode);
    window.open(started.verificationUri, "_blank", "noopener,noreferrer");
    const result = await waitForDeviceFlow(
      started.sessionToken,
      (input) => rpc.capabilities.deviceFlow.poll(input, { signal }),
      {
        signal,
        intervalSeconds: started.interval,
        expiresInSeconds: started.expiresIn,
        whenBack: (read) => {
          readOnReturn.current = read;
          return () => {
            if (readOnReturn.current === read) readOnReturn.current = null;
          };
        },
      },
    );
    if (signal.aborted) return false;
    setPrompt(null);
    if (result.status === "expired") throw new Error(t`Sign-in expired. Try again.`);
    if (result.status === "denied") throw new Error(t`Sign-in cancelled. Try again.`);
    return result.status === "connected";
  }

  const host = prompt ? new URL(prompt.verificationUri).host : "";
  const codePanel = prompt ? (
    <div className="mt-3 space-y-2 rounded-lg bg-muted/60 px-3 py-2">
      <p className="text-body-sm text-muted-foreground">
        <Trans>Enter this code at {host}</Trans>
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <code className="font-mono text-body-lg font-medium tracking-wider text-foreground">
          {prompt.userCode}
        </code>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => copyCode(prompt.userCode)}
          >
            {copied ? t`Copied` : t`Copy`}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => window.open(prompt.verificationUri, "_blank", "noopener,noreferrer")}
          >
            <Trans>Open</Trans>
          </Button>
        </div>
      </div>
    </div>
  ) : null;
  return { signIn, codePanel };
}

/** 토큰 대신 로그인으로 연결하는 앱의 연결 단계. 화면을 떠나면 기다리기를 멈춘다. */
export function DeviceSignIn({
  preset,
  onConnected,
  onUseToken,
}: {
  preset: McpSourcePreset;
  onConnected: () => void;
  onUseToken: () => void;
}) {
  const { t } = useLingui();
  const { signIn, codePanel } = useDeviceSignIn();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attempt = useRef<AbortController | null>(null);
  useEffect(() => () => attempt.current?.abort(), []);

  async function start() {
    attempt.current?.abort();
    const controller = new AbortController();
    attempt.current = controller;
    setBusy(true);
    setError(null);
    try {
      if (await signIn(preset.id, controller.signal)) onConnected();
    } catch (err) {
      if (!controller.signal.aborted) setError(errorText(err, t`Could not authorize this app`));
    } finally {
      if (attempt.current === controller) setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-body text-muted-foreground">
        {preset.id === "github" ? (
          <Trans>
            Bots will be able to read and change the repositories, issues, and pull requests your
            account can access.
          </Trans>
        ) : (
          preset.description
        )}
      </p>
      {codePanel}
      {error ? (
        <p role="alert" className="text-body text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" disabled={busy} onClick={() => void start()}>
          {busy ? t`Waiting…` : <Trans>Sign in to {preset.name}</Trans>}
        </Button>
        <Button type="button" variant="ghost" onClick={onUseToken}>
          <Trans>Enter a token instead</Trans>
        </Button>
      </div>
    </div>
  );
}
