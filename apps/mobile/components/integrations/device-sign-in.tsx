import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { waitForDeviceFlow } from "@rakazo/core";
import { bestEffort } from "@rakazo/logging/best-effort";
import { typeScale } from "@rakazo/ui-tokens";
import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { AppState, StyleSheet, Text, View } from "react-native";
import { native } from "../../lib/native/native";
import { openExternalUrl } from "../../lib/platform/open-url";
import type { SaveSend } from "../../lib/query/query";
import { NativeActionButton } from "../native/native-action-button";

/** `work`의 결과. 그 전에 멈추면 응답을 기다리지 않고 undefined이며, 늦은 실패는 버린다. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  const stopped = new Promise<undefined>((resolve) => {
    signal.addEventListener("abort", () => resolve(undefined), { once: true });
  });
  return Promise.race([work, stopped]);
}

/** 서비스의 로그인 화면을 열고, 거기에 넣을 코드를 보여 주며 승인을 기다린다. */
export function useDeviceSignIn() {
  const { t } = useLingui();
  const [prompt, setPrompt] = useState<{ userCode: string; verificationUri: string } | null>(null);
  const [copied, setCopied] = useState(false);

  function copy(code: string) {
    void bestEffort("copy device code", Clipboard.setStringAsync(code));
  }

  /** 연결되면 true, 화면을 떠나 멈추면 false. 만료되거나 거절하면 던진다. */
  async function signIn(
    send: SaveSend,
    presetId: string,
    signal: AbortSignal,
    /** 브라우저를 열어도 되는지. 떠난 화면 위로는 열지 않는다. */
    inView: () => boolean = () => true,
  ): Promise<boolean> {
    if (signal.aborted) return false;
    const started = await untilAborted(send("capabilities/deviceFlow/begin", { presetId }), signal);
    if (!started || signal.aborted || !inView()) return false;
    setPrompt({ userCode: started.userCode, verificationUri: started.verificationUri });
    setCopied(false);
    copy(started.userCode);
    void openExternalUrl(started.verificationUri);
    const wait = waitForDeviceFlow(
      started.sessionToken,
      (input) => send("capabilities/deviceFlow/poll", input),
      {
        signal,
        intervalSeconds: started.interval,
        expiresInSeconds: started.expiresIn,
        whenBack: (read) => {
          const subscription = AppState.addEventListener("change", (state) => {
            if (state === "active") read();
          });
          return () => subscription.remove();
        },
      },
    );
    const result = await untilAborted(wait, signal).finally(() =>
      // 새 시도가 띄운 코드를 지우지 않는다.
      setPrompt((shown) => (shown?.userCode === started.userCode ? null : shown)),
    );
    if (!result || signal.aborted) return false;
    if (result.status === "expired") throw new Error(t`Sign-in expired. Try again.`);
    if (result.status === "denied") throw new Error(t`Sign-in cancelled. Try again.`);
    return result.status === "connected";
  }

  const codePanel = prompt ? (
    <View style={[styles.panel, { backgroundColor: native.fillPressed }]}>
      <Text style={[typeScale.secondary, { color: native.secondaryLabel }]}>
        {t`Enter this code at ${ph({ host: new URL(prompt.verificationUri).host })}`}
      </Text>
      <View style={styles.row}>
        <Text selectable style={[styles.code, { color: native.label }]}>
          {prompt.userCode}
        </Text>
        <View style={styles.actions}>
          <NativeActionButton
            fill={false}
            prominence="secondary"
            label={copied ? t`Copied` : t`Copy`}
            onPress={() => {
              copy(prompt.userCode);
              setCopied(true);
            }}
          />
          <NativeActionButton
            fill={false}
            prominence="secondary"
            label={t`Open`}
            onPress={() => void openExternalUrl(prompt.verificationUri)}
          />
        </View>
      </View>
    </View>
  ) : null;
  return { signIn, codePanel };
}

const styles = StyleSheet.create({
  panel: { borderRadius: 10, gap: 6, paddingHorizontal: 12, paddingVertical: 10 },
  row: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    justifyContent: "space-between",
  },
  actions: { alignItems: "center", flexDirection: "row", gap: 8 },
  code: { fontVariant: ["tabular-nums"], letterSpacing: 1.5, ...typeScale.cardTitle },
});
