import { newClientId } from "@rakazo/core";
import { useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Alert, Text, View } from "react-native";
import { openNaver, requestNaver } from "../../lib/meetings/naver";
import { useMobileTokens } from "../../lib/native/native";
import { refreshRpcQueries } from "../../lib/query/query";
import { NativeActionButton } from "../native/native-action-button";

type Action = "setup" | "agenda" | "booking";
const sites = { mail: "네이버 메일", calendar: "네이버 캘린더", map: "네이버 지도" };
type ViewId = keyof typeof sites | Action;
export function MailBrowser() {
  const router = useRouter();
  const color = useMobileTokens();
  const [pending, wait] = useState(false);
  const [error, fail] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [],
  );
  const retry = useRef<Partial<Record<ViewId, string>>>({});
  function setup() {
    Alert.alert(
      "메일 설정을 맡길까요?",
      "네이버 비서가 메일 설정을 확인하고 외부 메일 앱의 접근(IMAP)을 허용해요. 로그인과 2단계 인증, 앱 비밀번호 발급은 직접 진행해 주세요.",
      [
        { text: "취소", style: "cancel" },
        { text: "설정 맡기기", onPress: () => void start("setup") },
      ],
    );
  }
  async function start(view: ViewId = "mail") {
    if (active.current) return;
    const task = new AbortController();
    active.current = task;
    wait(true);
    fail("");
    const timeout = setTimeout(() => task.abort(), 90000);
    try {
      const send = view === "setup" || view === "agenda" || view === "booking";
      const reply = await requestNaver(
        view,
        task.signal,
        send ? (retry.current[view] ??= newClientId()) : undefined,
      );
      if (!reply) return;
      const d = reply.data;
      if (send && reply.ok && d.taskId && d.botId && d.spaceId) {
        delete retry.current[view];
        if (reply.here()) {
          void refreshRpcQueries("bots/list");
          router.push({ pathname: "/thread", params: { botId: d.botId } });
        }
        return;
      }
      if (!reply.ok || !d.botId || !d.spaceId || !d.leaseId) {
        if (reply.current()) fail(reply.problem || "계정 연결을 확인하고 다시 열어 주세요.");
        return;
      }
      if (send) await reply.release();
      else await openNaver(reply, sites[view], router.push);
    } catch {
      if (active.current === task) fail("브라우저를 열지 못했어요. 잠시 후 다시 시도해 주세요.");
    } finally {
      clearTimeout(timeout);
      if (active.current === task) {
        active.current = null;
        wait(false);
      }
    }
  }
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text style={{ color: color.foreground, flex: 1, fontSize: 17, fontWeight: "600" }}>
          네이버
        </Text>
        <NativeActionButton
          disabled={pending}
          label={pending ? "여는 중…" : "브라우저 열기"}
          fill={false}
          onPress={() => void start()}
        />
      </View>
      <Text style={{ color: color.mutedForeground, fontSize: 14, lineHeight: 21 }}>
        처음에는 브라우저에서 로그인하고 화면을 닫아 주세요. 로그인은 서버의 전용 브라우저에 남을 수
        있어요.
      </Text>
      <NativeActionButton label="메일 설정 맡기기" disabled={pending} onPress={setup} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <NativeActionButton
          label="오늘·내일 일정 확인"
          disabled={pending}
          fill={false}
          prominence="secondary"
          onPress={() => void start("agenda")}
        />
        <NativeActionButton
          label="예약 준비"
          disabled={pending}
          fill={false}
          prominence="secondary"
          onPress={() => void start("booking")}
        />
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <NativeActionButton
          label="캘린더 열기"
          disabled={pending}
          fill={false}
          prominence="secondary"
          onPress={() => void start("calendar")}
        />
        <NativeActionButton
          label="지도 열기"
          disabled={pending}
          fill={false}
          prominence="secondary"
          onPress={() => void start("map")}
        />
      </View>
      {error ? (
        <Text accessibilityLiveRegion="polite" style={{ color: color.destructive }}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}
