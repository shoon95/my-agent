import { requireOptionalNativeModule } from "expo-modules-core";
import { useEffect, useState } from "react";
import {
  Alert,
  AppState,
  Linking,
  Platform,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { captureApiRequestContext, selectedSpaceId } from "../../lib/api/api";
import { currentSessionGeneration } from "../../lib/api/session";
import { ActionError, requestPersonal } from "../../lib/meetings/personal-api";
import { useMobileTokens } from "../../lib/native/native";
import {
  getLiveNotificationSettings,
  setLiveNotificationSettings,
} from "../../lib/notifications/live-notifications";
import { NativeActionButton as Button } from "../native/native-action-button";
import { MailBrowser } from "./MailBrowser";

type Source = { granted: boolean; selected: string[]; apps: { id: string; label: string }[] };
type Native = {
  mailAlertsEnabled: (base: string, token: string) => Promise<boolean>;
  enableMailAlerts: (base: string, token: string, enable: boolean) => Promise<void>;
  assistantApps: (base: string, token: string) => Promise<Source>;
  assistantSelect: (base: string, token: string, packages: string[]) => Promise<void>;
  assistantAccess: () => Promise<void>;
  assistantContact: () => Promise<string | null>;
};
const device =
  Platform.OS === "android" ? requireOptionalNativeModule<Native>("RakazoNotifications") : null;
type Status = { connected: boolean; last: number; busy: boolean; error: string };
type Result = { mailbox: Status; enabled?: boolean };
export function DeviceSources() {
  const c = useMobileTokens(),
    generation = currentSessionGeneration();
  const [selection, set] = useState<Source>();
  const [push, setPush] = useState(false);
  const [automatic, setAutomatic] = useState(false);
  const [mailbox, status] = useState<Status>();
  const [filter, filterApps] = useState(""),
    [active, open] = useState("");
  const [mail, address] = useState(""),
    [password, secret] = useState("");
  const [busy, lock] = useState(false),
    [message, show] = useState("");
  const [body, write] = useState(""),
    [kind, select] = useState("sms");
  const [events, display] = useState<string[]>([]);
  const current = () => generation === currentSessionGeneration();
  async function access() {
    const auth = await captureApiRequestContext(null);
    const token = auth.headers.authorization?.replace(/^Bearer /, "");
    if (!current() || !token || auth.sessionGeneration !== generation) throw Error();
    return [auth.apiBase, token] as const;
  }
  useEffect(() => {
    let mounted = true;
    const read = async () => {
      // 오프라인에서도 알림을 끌 수 있도록 이 기기의 상태를 먼저 읽는다.
      try {
        if (device?.mailAlertsEnabled) {
          const enabled = await device.mailAlertsEnabled(...(await access()));
          if (mounted && current()) setPush(enabled);
        }
      } catch {
        if (mounted && current()) show("이 기기의 알림 설정을 확인해 주세요.");
      }
      try {
        if (active === "알림" && device?.assistantApps) {
          const state = await device.assistantApps(...(await access()));
          if (mounted && current()) set(state);
        }
        const day = await requestPersonal<Result>(generation, "today");
        if (mounted && current()) {
          status(day.mailbox);
          setAutomatic(!!day.enabled);
        }
      } catch {
        if (mounted && current()) show("계정 연결을 다시 확인해 주세요.");
      }
    };
    void read();
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") void read();
    });
    return () => {
      mounted = false;
      sub.remove();
    };
  }, [active, generation]);
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    lock(true);
    show("");
    try {
      await fn();
    } catch (e) {
      if (current())
        show(e instanceof ActionError ? e.message : "권한과 연결을 확인하고 다시 시도해 주세요.");
    } finally {
      lock(false);
    }
  }
  function togglePush(enabled: boolean) {
    if (!device?.enableMailAlerts) return;
    void run(async () => {
      const [base, token] = await access();
      if (enabled) {
        const settings = await getLiveNotificationSettings();
        if (!current()) return;
        await setLiveNotificationSettings(
          { ...settings, liveConnection: true },
          base,
          token,
          selectedSpaceId() ?? "",
        );
      }
      if (!current()) return;
      await device.enableMailAlerts(base, token, enabled);
      const actual = await device.mailAlertsEnabled(base, token);
      if (current()) setPush(actual);
    });
  }
  function send(data: object) {
    void run(async () => {
      const result = await requestPersonal<Result>(generation, "today", data);
      if (!current()) return;
      if (result.mailbox) status(result.mailbox);
      write("");
      secret("");
      display([]);
      show(
        (data as { action?: string }).action === "disconnectMail"
          ? "네이버 메일 연결을 해제했어요."
          : (data as { action?: string }).action === "attachMail"
            ? "메일 읽기를 연결했어요. 중요 메일 알림을 켤 수 있어요."
            : "저장했어요. 오늘 → 기억에서 확인할 수 있어요.",
      );
    });
  }
  const heading = [s.title, { color: c.foreground }],
    muted = [s.note, { color: c.mutedForeground }],
    field = [s.input, { color: c.foreground, borderColor: c.border }];
  function toggle(name: string) {
    secret("");
    write("");
    show("");
    select("sms");
    display([]);
    open(active === name ? "" : name);
  }
  const nav = (label: string, title: string) => (
    <Button
      label={active === title ? "접기" : label}
      disabled={busy}
      fill={false}
      prominence="secondary"
      onPress={() => toggle(title)}
    />
  );
  return (
    <>
      <MailBrowser />
      <View style={s.row}>
        <Text style={[muted, { flex: 1 }]}>
          {mailbox?.connected ? "네이버 자동 확인 연결됨" : "메일 자동 확인 · 선택 사항"}
        </Text>
        {nav(mailbox?.connected ? "관리" : "자동 확인 연결", "메일")}
      </View>
      {device?.enableMailAlerts && (mailbox?.connected || push) ? (
        <View style={s.box}>
          <View style={s.row}>
            <Text style={[heading, { flex: 1 }]}>중요 메일 알림</Text>
            <Switch
              accessibilityLabel="중요 메일 알림"
              disabled={busy || (!push && (!mailbox?.connected || !automatic))}
              value={push}
              onValueChange={togglePush}
            />
          </View>
          <Text style={muted}>
            {!mailbox
              ? "서버에 연결할 수 없어도 이 기기의 알림을 끌 수 있어요."
              : !mailbox.connected
                ? "메일 연결이 끊겨 알림이 멈췄어요."
                : !automatic
                  ? "오늘에서 자동 제안을 켜 주세요."
                  : "하루 네 번 확인한 메일 중 회신이나 마감이 중요할 때 알려드려요. 제목과 발신자는 알림에 표시하지 않아요. 켜면 알림창에 수신 상태가 계속 표시돼요."}
          </Text>
        </View>
      ) : null}
      {active === "메일" && mailbox ? (
        mailbox.connected ? (
          <View style={s.box}>
            <Text style={muted}>
              {mailbox.error ||
                (mailbox.last
                  ? "최근 확인 · " + new Date(mailbox.last).toLocaleString("ko-KR")
                  : "연결됨")}
            </Text>
            <TextInput
              style={field}
              value={body}
              onChangeText={write}
              maxLength={80}
              placeholder="제목 검색 또는 최신 메일"
              placeholderTextColor={c.mutedForeground}
            />
            <Button
              disabled={busy}
              label="메일 확인"
              onPress={() => send({ action: "checkMail", query: body })}
            />
            <Button
              prominence="destructive"
              disabled={busy}
              label="연결 해제"
              onPress={() =>
                Alert.alert(
                  "메일 연결을 해제할까요?",
                  "저장한 앱 비밀번호와 메일 미리보기가 지워져요. 기존 대화와 작성한 초안은 남아요.",
                  [
                    { text: "취소", style: "cancel" },
                    { text: "해제", onPress: () => send({ action: "disconnectMail" }) },
                  ],
                )
              }
            />
          </View>
        ) : (
          <View style={s.box}>
            <Text style={muted}>
              IMAP 설정이 끝나면 네이버 보안설정 → 2단계 인증 → 관리에서 앱 비밀번호를 발급해 아래에
              한 번만 입력하세요. 서버가 암호화해 저장하고 비서는 최근 메일 8건의 제목과 미리보기를
              참고해요.
            </Text>
            <Button
              label="내 폰에서 네이버 보안설정 열기"
              fill={false}
              prominence="secondary"
              onPress={() =>
                void run(() =>
                  Linking.openURL("https://nid.naver.com/user2/help/myInfoV2?lang=ko_KR"),
                )
              }
            />
            <TextInput
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              autoComplete="off"
              value={mail}
              onChangeText={address}
              style={field}
              placeholder="이메일 주소"
              placeholderTextColor={c.mutedForeground}
            />
            <TextInput
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              value={password}
              onChangeText={secret}
              style={field}
              placeholder="앱 비밀번호만 입력"
              placeholderTextColor={c.mutedForeground}
            />
            <Button
              label="메일 읽기 연결"
              disabled={busy || !mail || !password}
              onPress={() => send({ action: "attachMail", mail, password })}
            />
          </View>
        )
      ) : null}
      {device?.assistantApps ? (
        <>
          <View style={s.row}>
            <Text style={heading}>선택한 앱 알림</Text>
            {nav("설정", "알림")}
          </View>
          {active === "알림" && selection ? (
            <View style={s.box}>
              <Text style={muted}>
                일정이 바뀌거나 배송이 늦어지면 다른 준비에 영향이 있는지 살펴보고 오늘 화면에서
                알려드려요.
              </Text>
              <Text style={muted}>
                안드로이드가 알림 접근을 허용해도 선택한 앱만 처리해요. 원문은 폰에 두고
                배송·일정·마감·개발 작업의 변경 유형과 시각, 앱 이름만 서버와 비서에 전달해요.
                인증·금융 알림은 제외해요.
              </Text>
              <Button
                label={selection.granted ? "알림 접근 관리" : "안드로이드에서 알림 접근 허용"}
                onPress={() => void run(() => device.assistantAccess())}
              />
              <TextInput
                style={field}
                value={filter}
                onChangeText={filterApps}
                placeholder="앱 이름 검색"
                placeholderTextColor={c.mutedForeground}
              />
              {selection.apps
                .filter((a) => a.label.toLowerCase().includes(filter.toLowerCase()))
                .sort(
                  (a, b) =>
                    Number(selection.selected.includes(b.id)) -
                    Number(selection.selected.includes(a.id)),
                )
                .slice(0, 16)
                .map((a) => {
                  const enabled = selection.selected.includes(a.id);
                  return (
                    <View key={a.id} style={s.row}>
                      <Text style={[heading, { flex: 1 }]}>{a.label}</Text>
                      <Switch
                        accessibilityLabel={a.label}
                        disabled={
                          busy ||
                          ((!selection.granted || selection.selected.length >= 16) && !enabled)
                        }
                        value={enabled}
                        onValueChange={(value) =>
                          void run(async () => {
                            const selected = value
                              ? [...selection.selected, a.id]
                              : selection.selected.filter((id) => id !== a.id);
                            await device.assistantSelect(...(await access()), selected);
                            set({ ...selection, selected });
                          })
                        }
                      />
                    </View>
                  );
                })}
              {selection.selected.length ? (
                <Button
                  label="모든 앱 전달 중지"
                  prominence="secondary"
                  onPress={() =>
                    void run(async () => {
                      await device.assistantSelect(...(await access()), []);
                      set({ ...selection, selected: [] });
                    })
                  }
                />
              ) : null}
            </View>
          ) : null}
        </>
      ) : null}
      <View style={s.row}>
        <Text style={heading}>휴대폰 자료</Text>
        {nav("선택", "기기")}
      </View>
      {active === "기기" ? (
        <View style={s.box}>
          <Text style={muted}>
            가져올 내용을 검토한 뒤 전달하세요. 선택한 내용만 개인 비서가 참고해요.
          </Text>
          <View style={s.row}>
            <Button
              label="문자"
              prominence="plain"
              fill={false}
              onPress={() => {
                select("sms");
                write("");
                display([]);
              }}
            />
            {device?.assistantContact ? (
              <Button
                label="연락처"
                prominence="plain"
                fill={false}
                onPress={() =>
                  void run(async () => {
                    const v = await device.assistantContact();
                    if (v && current()) {
                      select("contact");
                      write(v);
                      display([]);
                    }
                  })
                }
              />
            ) : null}
            <Button
              label="일정"
              prominence="plain"
              fill={false}
              onPress={() =>
                void run(async () => {
                  const cal = await import("expo-calendar");
                  const permission = await cal.requestCalendarPermissions();
                  if (!permission.granted || !current()) throw Error();
                  const calendars = await cal.getCalendars(cal.EntityTypes.EVENT);
                  const end = new Date(Date.now() + 7 * 86400000);
                  const upcoming = (
                    await Promise.all(
                      calendars.map(async (item) => item.listEvents(new Date(), end)),
                    )
                  )
                    .flat()
                    .filter((e) => e.status !== cal.EventStatus.CANCELED)
                    .sort((a, b) => +new Date(a.startDate) - +new Date(b.startDate))
                    .slice(0, 12);
                  if (!current()) return;
                  display(
                    upcoming.map(
                      (e) => new Date(e.startDate).toLocaleString("ko-KR") + " " + e.title,
                    ),
                  );
                  if (!upcoming.length) show("7일 안에 일정이 없어요.");
                })
              }
            />
          </View>
          {events.map((v, i) => (
            <Button
              key={i}
              label={v}
              prominence="secondary"
              onPress={() => {
                select("calendar");
                write(v);
                display([]);
              }}
            />
          ))}
          <TextInput
            multiline
            maxLength={700}
            value={body}
            onChangeText={write}
            placeholder={kind === "sms" ? "전달할 문자만 복사해 붙여 넣으세요" : "선택한 내용"}
            placeholderTextColor={c.mutedForeground}
            style={field}
          />
          <Button
            disabled={busy || !body.trim()}
            label="비서에게 전달"
            onPress={() =>
              send({
                action: "device",
                kind,
                label: kind === "contact" ? "연락처" : kind === "calendar" ? "휴대폰 일정" : "문자",
                text: body,
              })
            }
          />
        </View>
      ) : null}
      {message ? (
        <Text accessibilityLiveRegion="polite" style={muted}>
          {message}
        </Text>
      ) : null}
    </>
  );
}
const s = StyleSheet.create({
  title: { fontSize: 17, fontWeight: "600" },
  note: { fontSize: 14, lineHeight: 21 },
  box: { gap: 12 },
  row: { flexDirection: "row", gap: 8, alignItems: "center", justifyContent: "space-between" },
  input: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, padding: 14, fontSize: 15 },
});
