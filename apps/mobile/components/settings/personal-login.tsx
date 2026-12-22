import { t } from "@lingui/core/macro";
import { useRouter } from "expo-router";
import { useRef, useEffect, useState } from "react";
import { Alert, KeyboardAvoidingView, Platform, StyleSheet, Text } from "react-native";
import { loginIssue, validateLogin, type LoginInfo } from "@rakazo/core";
import { captureApiRequestContext, currentApiBase, fetchMobileJson } from "../../lib/api/api";
import { currentSessionGeneration } from "../../lib/api/session";
import { useThemedStyles } from "../../lib/native/native";
import { mobileTokens } from "../../lib/appearance/appearance";
import { queryClient, accountRpcQuery } from "../../lib/query/query";
import { SettingsScreen } from "./settings-screen";
import { NativeActionButton } from "../native/native-action-button";
import { SettingsGroup, SettingsInputRow } from "./settings-group";

import { personalServer } from "../../lib/settings/personal-server";
async function request(
  generation: number,
  data?: { email: string; password: string; current: string },
) {
  const context = await captureApiRequestContext(null);
  const active = () =>
    personalServer() &&
    generation === currentSessionGeneration() &&
    context.sessionGeneration === generation &&
    context.apiBase === currentApiBase();
  if (!active() || !context.headers.authorization) throw Error("session");
  const { response, body } = await fetchMobileJson<LoginInfo | null>(
    context.apiBase + "/ext/moa/login-settings",
    {
      method: data ? "POST" : "GET",
      redirect: "error",
      headers: {
        ...context.headers,
        "x-moa-mobile": "1",
        "x-personal": "1",
        "content-type": "application/json",
      },
      body: data ? JSON.stringify(data) : undefined,
    },
    null,
    context.apiBase,
  );
  if (!active() || (response.status === 403 && !body?.error)) throw Error("session");
  if (!response.ok || !body?.email) throw Error(body?.error || "server");
  return body.email;
}

export function PersonalLogin() {
  const router = useRouter();
  const styles = useThemedStyles(createStyles);
  const [email, setEmail] = useState(""),
    [current, setCurrent] = useState(""),
    [password, setPassword] = useState(""),
    [confirm, setConfirm] = useState("");
  const [error, warn] = useState(""),
    [pending, wait] = useState(false),
    [original, setOriginal] = useState("");
  const saving = useRef(false),
    generation = useRef(currentSessionGeneration()).current;
  useEffect(() => {
    let alive = true;
    void request(generation)
      .then((value) => {
        if (!alive) return;
        setOriginal(value);
        if (!value.endsWith("@rakazo.test")) setEmail(value);
      })
      .catch(() => {
        if (alive) warn(t`관리자 계정으로 로그인한 뒤 다시 열어 주세요.`);
      });
    return () => {
      alive = false;
    };
  }, [generation]);
  async function save() {
    if (saving.current) return;
    const issue = validateLogin(email, password, confirm);
    if (issue) {
      warn(loginIssue(issue));
      return;
    }
    saving.current = true;
    wait(true);
    warn("");
    try {
      const changed = await request(generation, {
        email: email.trim(),
        current,
        password,
      });
      setCurrent("");
      setPassword("");
      setConfirm("");
      setOriginal(changed);
      setEmail(changed);
      const me = accountRpcQuery("me");
      queryClient.setQueryData(me.queryKey, (v) => v && { ...v, email: changed });
      void queryClient.invalidateQueries({ queryKey: me.queryKey });
      Alert.alert(
        t`로그인 정보를 변경했어요`,
        t`Mac이 연결되면 키체인에 자동으로 저장돼요. 다른 기기에서는 새 정보로 로그인하세요.`,
        [
          {
            text: t`확인`,
            onPress: () => (router.canGoBack() ? router.back() : router.replace("/account")),
          },
        ],
      );
    } catch (e) {
      warn(loginIssue(e instanceof Error ? e.message : undefined));
    } finally {
      wait(false);
      saving.current = false;
    }
  }
  const enabled = !!original && !pending;
  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={styles.page}
    >
      <SettingsScreen keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
        <SettingsGroup label={t`로그인 이메일`} footer={t`기존 봇과 대화는 그대로 유지돼요.`}>
          <SettingsInputRow
            placeholder={t`이메일 주소`}
            accessibilityLabel={t`로그인 이메일`}
            autoComplete="email"
            keyboardType="email-address"
            autoCorrect={false}
            autoCapitalize="none"
            editable={enabled}
            maxLength={254}
            value={email}
            onChangeText={setEmail}
          />
        </SettingsGroup>
        <SettingsGroup
          label={t`비밀번호`}
          footer={
            original.endsWith("@rakazo.test")
              ? t`현재 비밀번호를 모르면 Mac에서 ‘로그인 설정.command’를 열어 바로 설정하세요.`
              : t`변경하면 다른 기기에서 로그아웃돼요. Mac이 연결되면 키체인도 갱신돼요.`
          }
        >
          {[
            [t`현재 비밀번호`, current, setCurrent],
            [t`새 비밀번호 (8자 이상)`, password, setPassword],
            [t`새 비밀번호 확인`, confirm, setConfirm],
          ].map(([label, value, edit], i) => (
            <SettingsInputRow
              key={i}
              accessibilityLabel={String(label)}
              placeholder={String(label)}
              autoComplete={i === 0 ? "current-password" : "new-password"}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              maxLength={128}
              editable={enabled}
              value={String(value)}
              onChangeText={edit as (v: string) => void}
            />
          ))}
        </SettingsGroup>
        {original.endsWith("@rakazo.test") ? (
          <Text
            style={styles.hint}
          >{t`다른 기기에서 로그아웃되고 Mac이 연결되면 키체인이 갱신돼요.`}</Text>
        ) : null}
        {error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        ) : null}
        <NativeActionButton
          label={t`로그인 정보 저장`}
          disabled={!enabled || !current || !password || !email.trim() || !confirm}
          busy={pending}
          onPress={() => void save()}
        />
      </SettingsScreen>
    </KeyboardAvoidingView>
  );
}
function createStyles() {
  const tokens = mobileTokens();
  return StyleSheet.create({
    page: { flex: 1 },
    content: { gap: 16 },
    hint: { fontSize: 14, color: tokens.mutedForeground },
    error: { fontSize: 14, color: tokens.destructive },
  });
}
