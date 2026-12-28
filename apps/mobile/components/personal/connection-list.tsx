import { useRouter } from "expo-router";
import type { ReactNode } from "react";
import { useState } from "react";
import { currentSessionGeneration } from "../../lib/api/session";
import { useRunningMailReviews } from "../../lib/integrations/mail-reviews";
import { requestPersonal } from "../../lib/meetings/personal-api";
import type { BirthdayDay } from "../../lib/phone-data/birthdays";
import { birthdayPhone } from "../../lib/phone-data/birthdays";
import { accountQuery } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import { SettingsFooter, SettingsGroup, SettingsRow } from "../settings/settings-group";
import { ListSearchInput } from "../ui/list-search-input";
import { useAssistantChat } from "./assistant-chat";
import { Birthdays } from "./Birthdays";
import { Mark, ServiceIcon } from "./connection-parts";
import type { ConnectionId } from "./connection-services";
import { connectionServices } from "./connection-services";
import { DeviceSources, readsAppAlerts } from "./DeviceSources";
import { GoogleConnections, useGoogle } from "./GoogleConnections";
import { PeopleConnections } from "./PeopleConnections";

/** 연결할 수 있는 서비스와 지금 상태. */
export function ServiceList() {
  const router = useRouter();
  const chat = useAssistantChat();
  const google = useGoogle();
  const reviews = useRunningMailReviews();
  const generation = currentSessionGeneration();
  const day = useScreenQuery(
    accountQuery("personal-today", () =>
      requestPersonal<BirthdayDay & { mailbox?: { connected: boolean } }>(generation, "today"),
    ),
  ).data;
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const open = (service: string) =>
    router.push({ pathname: "/today", params: { section: "connections", service } });

  /** 연결 여부. 켜고 끄는 것이 아니거나 아직 모르면 undefined, 이 폰이나 서버에 없으면 null. */
  const state = (id: ConnectionId): boolean | null | undefined => {
    const row = google.rows.find((item) => item.preset.id === id);
    if (row) return google.list.data ? row.connected > 0 : undefined;
    if (id === "naver") return day?.mailbox?.connected;
    if (id === "alerts") return readsAppAlerts ? undefined : null;
    if (id === "birthdays")
      return !birthdayPhone() || day?.birthdays === undefined ? null : Boolean(day.birthdays);
    return undefined;
  };
  const rows = connectionServices.flatMap((item) => {
    const on = state(item.id);
    if (on === null || !`${item.title} ${item.detail}`.toLowerCase().includes(needle)) return [];
    const row = google.rows.find(({ preset }) => preset.id === item.id);
    const again = row?.accounts.find(
      (server) => server.enabled && server.oauthStatus === "reconnect",
    );
    // 처음 잇는 구글은 한 번 눌러 바로 로그인한다. 나머지는 상세에서 정한다. 다른 공간에서 메일과 일정을
    // 자동으로 확인하고 있으면 상세에서 끌 수 있어야 한다.
    const review = item.id !== "google-drive" && (!reviews.ready || reviews.running.length > 0);
    const direct = on === false && row && row.accounts.length === 0 && !review;
    return [
      {
        group: on ? "연결됨" : item.group,
        node: (
          <SettingsRow
            key={item.id}
            title={item.title}
            detail={again ? "다시 로그인해 주세요" : item.detail}
            leading={<ServiceIcon id={item.id} />}
            chevron={on === undefined ? "right" : undefined}
            trailing={on === undefined ? null : <Mark on={on && !again} />}
            disabled={direct ? google.busy : false}
            accessibilityLabel={`${item.title}, ${on ? "연결됨" : direct ? "연결하기" : item.detail}`}
            onPress={() => (direct ? google.connect.run({ preset: row.preset }) : open(item.id))}
          />
        ),
      },
    ];
  });
  const group = (label: string, ...more: ReactNode[]) => (
    <SettingsGroup key={label} label={label}>
      {rows.filter((row) => row.group === label).map((row) => row.node)}
      {more}
    </SettingsGroup>
  );
  const vault = "개인 금고 사이트 로그인, 카드, 주소 맡기기";
  const typed = query.trim();
  return (
    <>
      <DeviceSources part="list" />
      <ListSearchInput
        query={query}
        setQuery={setQuery}
        placeholder="앱 또는 서비스 검색"
        style={{ marginBottom: 0 }}
      />
      {google.connect.pending || google.problem || google.notice ? (
        <SettingsFooter>
          {google.connect.pending ? "로그인을 기다리고 있어요." : google.problem || google.notice}
        </SettingsFooter>
      ) : null}
      {group("연결됨")}
      {group("메일과 일정")}
      {group("휴대폰")}
      {group(
        "사람과 금고",
        vault.includes(needle) ? (
          <SettingsRow
            key="vault"
            title="개인 금고"
            detail="사이트 로그인, 카드, 주소 맡기기"
            leading={<ServiceIcon id="vault" />}
            chevron="right"
            onPress={() => router.push("/vault")}
          />
        ) : null,
      )}
      <SettingsGroup label="찾는 앱이 없나요?">
        {chat ? (
          <SettingsRow
            key="ask"
            title={typed ? `“${typed}” 연결 부탁하기` : "비서에게 말하기"}
            detail="쓰고 싶은 앱을 말하면 방법을 찾아요"
            leading={<ServiceIcon id="ask" />}
            chevron="right"
            onPress={() => chat(`${typed || "[앱 이름]"} 쓸 수 있게 연결해 줘`)}
          />
        ) : null}
        <SettingsRow
          key="more"
          title="더 많은 앱"
          detail="Notion, Slack 같은 앱과 플러그인"
          leading={<ServiceIcon id="more" />}
          chevron="right"
          onPress={() => router.push("/integrations")}
        />
      </SettingsGroup>
    </>
  );
}

/** 서비스 하나의 상세. */
export function Service({ id, asks }: { id: ConnectionId; asks: readonly string[] }) {
  // 구글은 연결한 공간의 비서가 읽는다. 네이버는 내 자료라 혼자 쓰는 공간의 비서만 읽는다.
  const chat = useAssistantChat(id === "naver");
  const body = {
    naver: () => <DeviceSources part="naver" />,
    alerts: () => <DeviceSources part="alerts" />,
    phone: () => <DeviceSources part="phone" />,
    birthdays: () => <Birthdays />,
    people: () => <PeopleConnections />,
  };
  return (
    <>
      {chat && asks.length ? (
        <SettingsGroup label="비서에게 이렇게 말해 보세요">
          {asks.map((prompt) => (
            <SettingsRow key={prompt} title={prompt} chevron="right" onPress={() => chat(prompt)} />
          ))}
        </SettingsGroup>
      ) : null}
      {id in body ? body[id as keyof typeof body]() : <GoogleConnections service={id} />}
    </>
  );
}
