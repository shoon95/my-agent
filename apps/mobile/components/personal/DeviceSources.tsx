import { requireOptionalNativeModule } from "expo-modules-core";
import { useEffect, useRef, useState } from "react";
import { Alert, AppState, Platform, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { captureApiRequestContext, currentApiBase, selectedSpaceId } from "../../lib/api/api";
import { currentSessionGeneration } from "../../lib/api/session";
import { ActionError, mailTimeout, requestPersonal } from "../../lib/meetings/personal-api";
import { useMobileTokens } from "../../lib/native/native";
import {
  getLiveNotificationSettings,
  setLiveNotificationSettings,
} from "../../lib/notifications/live-notifications";
import { NativeActionButton as Button } from "../native/native-action-button";
import { MailBrowser } from "./MailBrowser";
import type { MailKeeper } from "./MailConnect";
import { MailConnect } from "./MailConnect";
import { mailReading } from "./mail-reading";

type Source = { granted: boolean; selected: string[]; apps: { id: string; label: string }[] };
type Native = {
  mailAlertsEnabled: (base: string, token: string) => Promise<boolean>;
  enableMailAlerts: (base: string, token: string, enable: boolean) => Promise<void>;
  /** 이 기능이 없는 앱 빌드에서는 비밀번호를 서버에 맡기는 기존 연결을 쓴다. */
  mailPasswordKept?: (base: string, token: string) => Promise<boolean>;
  keepMailPassword?: (base: string, token: string, password: string) => Promise<void>;
  assistantApps: (base: string, token: string) => Promise<Source>;
  assistantSelect: (base: string, token: string, packages: string[]) => Promise<void>;
  assistantAccess: () => Promise<void>;
  assistantContact: () => Promise<string | null>;
};
const device =
  Platform.OS === "android" ? requireOptionalNativeModule<Native>("RakazoNotifications") : null;
type Status = {
  connected: boolean;
  /** 비밀번호를 맡은 곳. 이전 서버는 보내지 않는다. */
  keeper?: "server" | "phone" | null;
  last: number;
  busy: boolean;
  error: string;
};
type Result = { mailbox: Status; enabled?: boolean };
export function DeviceSources() {
  const c = useMobileTokens(),
    generation = currentSessionGeneration();
  const [selection, set] = useState<Source>();
  const [push, setPush] = useState(false);
  const [automatic, setAutomatic] = useState(false);
  const [mailbox, status] = useState<Status>();
  const [kept, setKept] = useState<boolean>();
  // 메일 연결을 시작하고 끝낼 때마다 1씩 는다. 홀수면 연결하는 중이다.
  const linking = useRef(0);
  const [filter, filterApps] = useState(""),
    [active, open] = useState("");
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
      const at = linking.current;
      let here = false;
      // 오프라인에서도 알림을 끌 수 있도록 이 기기의 상태를 먼저 읽는다.
      try {
        if (device?.mailAlertsEnabled) {
          const alerting = await device.mailAlertsEnabled(...(await access()));
          if (mounted && current()) setPush(alerting);
        }
        if (device?.mailPasswordKept) {
          here = await device.mailPasswordKept(...(await access()));
          if (mounted && current()) setKept(here);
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
        // 연결하는 동안 읽은 상태는 곧 달라지므로 쓰지 않는다.
        if (!mounted || !current() || at % 2 || at !== linking.current) return;
        status(day.mailbox);
        setAutomatic(!!day.enabled);
        // 연결에 실패했거나 다른 곳에서 해제했다. 끌 버튼이 없으니 남은 비밀번호를 지우고 알림을 끈다.
        if (day.mailbox.connected || day.mailbox.busy) return;
        if (here) await keeper?.keep("");
        // 실시간 연결을 꺼 둔 폰은 켜 둔 알림도 꺼짐으로 읽히므로, 읽은 값과 상관없이 끈다.
        if (keeper) await setAlerts(false);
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
  /** 앱을 닫아도 서버 신호를 받도록 실시간 연결을 켠다. */
  async function goLive() {
    const [base, token] = await access();
    const settings = await getLiveNotificationSettings();
    if (!current()) throw Error();
    await setLiveNotificationSettings(
      { ...settings, liveConnection: true },
      base,
      token,
      selectedSpaceId() ?? "",
    );
  }
  async function setAlerts(enabled: boolean) {
    if (!device?.enableMailAlerts) return;
    if (enabled) await goLive();
    if (!current()) return;
    const [base, token] = await access();
    await device.enableMailAlerts(base, token, enabled);
    const actual = await device.mailAlertsEnabled(base, token);
    if (current()) setPush(actual);
  }
  const togglePush = (enabled: boolean) => void run(() => setAlerts(enabled));
  // 서버의 비밀번호 요청은 https 연결로만 받는다.
  const save = currentApiBase().startsWith("https://") ? device?.keepMailPassword : undefined;
  const keeper: MailKeeper | undefined = save && {
    prepare: goLive,
    keep: async (password) => {
      await save(...(await access()), password);
      if (current()) setKept(!!password);
    },
  };
  async function connected(result: Result) {
    if (!current()) return;
    status(result.mailbox);
    // 중요한 메일을 먼저 알려 주는 것이 기본이다. 켜지 못해도 메일 연결은 끝난 것이다.
    const proactive = result.enabled ?? automatic;
    let next = "메일 읽기를 연결했어요. 중요 메일 알림을 켤 수 있어요.";
    if (!proactive)
      next = "메일을 연결했어요. 오늘에서 자동 제안을 켜면 중요한 메일을 알려드릴 수 있어요.";
    else if (keeper)
      await setAlerts(true).then(
        () => {
          next = "메일을 연결했어요. 중요한 메일이 오면 알려드릴게요.";
        },
        () => {},
      );
    if (current()) show(next);
  }
  function send(data: { action: string; [key: string]: unknown }) {
    const { action } = data;
    void run(async () => {
      // 폰에 둔 비밀번호를 서버가 요청할 수 있어야 확인할 수 있다.
      if (action === "checkMail" && mailbox?.keeper === "phone") await goLive();
      const result = await requestPersonal<Result>(
        generation,
        "today",
        data,
        action === "checkMail" ? mailTimeout : undefined,
      );
      if (action === "disconnectMail") {
        await keeper?.keep("");
        // 켜진 채로 두면 상단 표시가 "중요 메일 알림 켜짐"으로 남는다.
        await setAlerts(false);
      }
      if (!current()) return;
      if (result.mailbox) status(result.mailbox);
      write("");
      display([]);
      show(
        action === "disconnectMail"
          ? "네이버 메일 연결을 해제했어요."
          : action === "checkMail"
            ? "메일을 확인했어요."
            : "저장했어요. 오늘 → 기억에서 확인할 수 있어요.",
      );
    });
  }
  const heading = [s.title, { color: c.foreground }],
    muted = [s.note, { color: c.mutedForeground }],
    field = [s.input, { color: c.foreground, borderColor: c.border }];
  function toggle(name: string) {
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
                  : "하루 네 번 확인한 메일 중 회신이나 마감이 중요할 때 알려드려요. 제목과 발신자는 알림에 표시하지 않아요."}
          </Text>
        </View>
      ) : null}
      {active === "메일" && mailbox ? (
        mailbox.connected ? (
          <View style={s.box}>
            <Text style={muted}>
              {(mailbox.keeper === "phone" && kept === false
                ? "앱 비밀번호가 이 폰에 없어 메일을 확인할 수 없어요. 연결한 폰을 쓰거나, 연결을 해제한 뒤 이 폰에서 다시 연결해 주세요."
                : mailbox.error) ||
                (mailbox.last
                  ? "최근 확인 · " + new Date(mailbox.last).toLocaleString("ko-KR")
                  : "연결됨")}
            </Text>
            <Text style={muted}>{mailReading}</Text>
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
                  "저장한 앱 비밀번호와 메일 미리보기, 하겠다고 하신 문장, 찾은 정기 결제가 지워져요. 지난 아침 브리핑에서도 정기 결제가 빠지고, 정기 결제만 있던 카드는 사라져요. 기존 대화와 나머지 브리핑, 할 일, 작성한 초안은 남아요.",
                  [
                    { text: "취소", style: "cancel" },
                    { text: "해제", onPress: () => send({ action: "disconnectMail" }) },
                  ],
                )
              }
            />
          </View>
        ) : (
          <MailConnect<Result>
            generation={generation}
            keeper={mailbox.keeper === undefined ? undefined : keeper}
            onBusy={(value) => {
              linking.current += 1;
              lock(value);
            }}
            onConnected={connected}
          />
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
