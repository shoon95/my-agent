import { bestEffort } from "@rakazo/logging/best-effort";
import { mobileRadius, typeScale } from "@rakazo/ui-tokens";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Linking, StyleSheet, Text, TextInput, View } from "react-native";
import { openNaver, requestNaver } from "../../lib/meetings/naver";
import { ActionError, mailTimeout, requestPersonal } from "../../lib/meetings/personal-api";
import { useMobileTokens } from "../../lib/native/native";
import { NativeActionButton as Button } from "../native/native-action-button";
import { MailReading } from "./mail-reading";

/** 앱 비밀번호를 맡는 이 폰. */
export type MailKeeper = {
  /** 메일 확인에 답할 수 있게 실시간 연결을 켠다. 알림이 막혀 있으면 실패한다. */
  prepare: () => Promise<void>;
  /** 빈 값이면 지운다. */
  keep: (password: string) => Promise<void>;
};
const address = /^[a-z0-9._-]{2,50}@naver[.]com$/;
const retry = "계정 연결을 확인하고 다시 시도해 주세요.";
const progress = {
  imap: "네이버에서 메일 접근을 켜는 중이에요. 1분 넘게 걸릴 수 있어요. 이 화면에서 기다려 주세요.",
  password: "앱 비밀번호를 만드는 중이에요. 1분 넘게 걸릴 수 있어요. 이 화면에서 기다려 주세요.",
  attach: "메일이 잘 읽히는지 확인하는 중이에요.",
};
/** 사용자가 직접 할 일. 열리는 네이버 화면의 제목과, 돌아왔을 때 보여 줄 안내다. */
const steps: Record<string, [title: string, next: string]> = {
  login: ["네이버에 로그인", "로그인했으면 이어서 연결을 눌러 주세요."],
  identity: ["네이버 본인 확인", "본인 확인을 마쳤으면 이어서 연결을 눌러 주세요."],
  twoFactor: ["2단계 인증 켜기", "2단계 인증을 켰으면 이어서 연결을 눌러 주세요."],
};
/** 비서가 더 할 수 없어 앱 비밀번호를 직접 입력해야 하는 경우. */
const manualSteps: Record<"copy" | "imap" | "password", [title: string, next: string]> = {
  copy: [
    "앱 비밀번호 적어 두기",
    "앱 비밀번호를 만들었지만 자동으로 읽지 못했어요. 네이버 화면에 보인 비밀번호를 아래에 입력해 주세요.",
  ],
  imap: [
    "네이버 화면 확인",
    "네이버 화면이 예상과 달라 멈췄어요. 위의 메일 설정 맡기기로 메일 접근(IMAP)을 켠 뒤 앱 비밀번호를 직접 만들어 아래에 입력해 주세요.",
  ],
  password: [
    "네이버 화면 확인",
    "네이버 화면이 예상과 달라 멈췄어요. 앱 비밀번호를 직접 만들어 아래에 입력해 주세요.",
  ],
};

export function MailConnect<T>({
  generation,
  keeper,
  onBusy,
  onConnected,
}: {
  generation: number;
  /** 없으면 비밀번호를 서버에 맡기는 직접 연결만 보여 준다. */
  keeper?: MailKeeper;
  onBusy: (busy: boolean) => void;
  onConnected: (result: T) => Promise<void> | void;
}) {
  const c = useMobileTokens();
  const router = useRouter();
  const [mail, setMail] = useState("");
  const [password, setPassword] = useState("");
  const [manual, setManual] = useState(!keeper);
  const [resume, setResume] = useState(false);
  // 앱 비밀번호를 만든 뒤에 다시 맡기면 하나가 더 생긴다.
  const [made, setMade] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, show] = useState("");
  const working = useRef(false);
  const request = useRef<AbortController | null>(null);
  // 이어서 할 때 이미 켠 IMAP으로 돌아가면 본인 확인을 마친 화면을 벗어나게 된다.
  const imapOn = useRef(false);
  // 비밀번호가 네이버 화면에 남아 있다. 봇이 보지 못하게 치워야 한다.
  const exposed = useRef(false);
  useEffect(
    () => () => {
      request.current?.abort();
      void clear();
    },
    [],
  );
  const target = mail.trim().toLowerCase();

  async function run(work: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    onBusy(true);
    show("");
    try {
      if (!address.test(target))
        throw new ActionError("네이버 메일 주소를 끝까지 입력해 주세요. 예: moa@naver.com");
      await keeper?.prepare().catch(() => {
        throw new ActionError("폰에 둔 비밀번호로 메일을 확인하려면 이 앱의 알림을 허용해 주세요.");
      });
      await work();
    } catch (e) {
      show(e instanceof ActionError ? e.message : "연결하지 못했어요. 잠시 후 다시 시도해 주세요.");
    } finally {
      working.current = false;
      setBusy(false);
      onBusy(false);
    }
  }
  async function naver(view: "imap" | "password" | "mail") {
    const task = new AbortController();
    request.current = task;
    const timeout = setTimeout(() => task.abort(), 90000);
    try {
      return await requestNaver(view, task.signal);
    } finally {
      clearTimeout(timeout);
      request.current = null;
    }
  }
  /** 비밀번호가 남은 네이버 화면을 메일 화면으로 바꾼다. 실패하면 이 화면을 닫을 때 다시 한다. */
  async function clear() {
    if (!exposed.current) return;
    const reply = await bestEffort("clear the Naver password screen", naver("mail"));
    if (!reply?.data.leaseId) return;
    exposed.current = false;
    await reply.release();
  }
  /** 한 단계를 맡긴다. 사용자가 할 일이 남으면 네이버 화면을 열고 아무것도 주지 않는다. */
  async function ask(view: "imap" | "password") {
    show(progress[view]);
    const reply = await naver(view);
    if (!reply?.ok) throw new ActionError(reply?.problem || retry);
    if (reply.data.state !== "handoff") return reply.data;
    const reason = reply.data.reason ?? "";
    const step = steps[reason];
    const [title, next] = step ?? manualSteps[reason === "copy" ? "copy" : view];
    if (reason === "copy") {
      setMade(true);
      exposed.current = true;
    }
    if (!step) setManual(true);
    if (!(await openNaver(reply, title, router.push))) throw new ActionError(retry);
    if (step) setResume(true);
    show(next);
  }
  function connect() {
    void run(async () => {
      if (!imapOn.current && !(await ask("imap"))) return;
      imapOn.current = true;
      const issued = await ask("password");
      if (!issued) return;
      if (!issued.password) throw new ActionError(retry);
      setMade(true);
      await attach(issued.password);
    });
  }
  async function attach(secret: string) {
    show(progress.attach);
    let result: T;
    try {
      await clear();
      // 만든 비밀번호는 다시 볼 수 없으므로 확인하기 전에 폰에 저장한다.
      await keeper?.keep(secret);
      result = await requestPersonal<T>(
        generation,
        "today",
        { action: "attachMail", mail: target, password: secret, ...(keeper && { keep: "phone" }) },
        mailTimeout,
      );
    } catch (e) {
      // 서버가 거절했을 때만 지운다. 응답을 못 받았으면 이미 연결됐을 수 있다.
      if (e instanceof ActionError)
        await bestEffort("forget the refused mail password", keeper?.keep(""));
      setPassword(secret);
      setManual(true);
      throw e;
    }
    await onConnected(result);
  }

  const muted = [s.note, { color: c.mutedForeground }];
  const field = [s.input, { color: c.foreground, borderColor: c.border }];
  return (
    <View style={s.box}>
      <Text style={muted}>
        {keeper
          ? "네이버 로그인과 본인 확인만 해 주세요. 메일 접근 켜기와 앱 비밀번호 만들기는 비서가 대신해요."
          : "IMAP 설정이 끝나면 네이버 보안설정 → 2단계 인증 → 관리에서 앱 비밀번호를 발급해 아래에 한 번만 입력하세요. 서버가 암호화해 저장해요."}
      </Text>
      <TextInput
        accessibilityLabel="네이버 메일 주소"
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
        autoComplete="off"
        value={mail}
        onChangeText={setMail}
        editable={!busy}
        style={field}
        placeholder="네이버 메일 주소"
        placeholderTextColor={c.mutedForeground}
      />
      {keeper && !made ? (
        <Button
          label={
            busy
              ? "연결하는 중…"
              : resume
                ? "이어서 연결"
                : manual
                  ? "자동으로 연결하기"
                  : "네이버 메일 연결"
          }
          disabled={busy || !mail}
          prominence={manual ? "secondary" : undefined}
          onPress={connect}
        />
      ) : null}
      {message ? (
        <Text accessibilityLiveRegion="polite" style={muted}>
          {message}
        </Text>
      ) : null}
      {manual ? (
        <>
          <Button
            label="내 폰에서 네이버 보안설정 열기"
            fill={false}
            prominence="secondary"
            onPress={() =>
              void Linking.openURL("https://nid.naver.com/user2/help/myInfoV2?lang=ko_KR").catch(
                () => show("브라우저를 열지 못했어요."),
              )
            }
          />
          <TextInput
            accessibilityLabel="앱 비밀번호"
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            value={password}
            onChangeText={setPassword}
            editable={!busy}
            style={field}
            placeholder="앱 비밀번호만 입력"
            placeholderTextColor={c.mutedForeground}
          />
          <Button
            label="입력한 비밀번호로 연결"
            disabled={busy || !mail || !password}
            onPress={() => void run(() => attach(password))}
          />
        </>
      ) : (
        <Button
          label="앱 비밀번호를 직접 입력할게요"
          disabled={busy}
          fill={false}
          prominence="plain"
          onPress={() => setManual(true)}
        />
      )}
      <MailReading
        keep={
          keeper &&
          "비밀번호는 이 폰에만 암호화해 두고, 서버는 메일을 확인하거나 첨부를 열 때만 잠깐 받아 써요."
        }
      />
    </View>
  );
}
const s = StyleSheet.create({
  note: typeScale.secondary,
  box: { gap: 12 },
  input: {
    ...typeScale.body,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: mobileRadius.input,
    padding: 14,
  },
});
