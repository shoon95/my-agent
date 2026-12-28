import { useQuery } from "@tanstack/react-query";
import * as SecureStore from "expo-secure-store";
import * as Updates from "expo-updates";
import { Alert, Platform } from "react-native";
import { currentApiBase } from "../api/api";
import { currentSessionGeneration } from "../api/session";
import { requestPersonal } from "../meetings/personal-api";
import { queryClient } from "../query/query";
import { isAppVisible, subscribeAppState } from "./app-foreground";
import { openExternalUrl } from "./open-url";

type Install = { url: string; runtime: string };

const ASKED_KEY = "moa.phone-install.asked";
const CHECK_MS = 60 * 60_000;

/** 새 화면을 스스로 받는 개인용 안드로이드 앱만 묻는다. */
const supported = () =>
  Platform.OS === "android" && process.env.EXPO_PUBLIC_MOA === "1" && Updates.isEnabled;

function installRead() {
  const generation = currentSessionGeneration();
  return {
    queryKey: ["phone-install", currentApiBase(), generation],
    queryFn: () => requestPersonal<Install>(generation, "installer"),
    staleTime: CHECK_MS,
  };
}

/** 깔린 앱과 지문이 다를 때만 새로 깔아야 한다. 화면만 다른 것은 앱이 스스로 받는다. */
const needed = (latest?: Install) =>
  latest && Updates.runtimeVersion && latest.runtime !== Updates.runtimeVersion ? latest : null;

export function usePhoneInstall(): Install | null {
  return needed(useQuery({ ...installRead(), enabled: supported() }, queryClient).data);
}

export function openPhoneInstall({ url }: Install) {
  void openExternalUrl(url);
}

/** 앱을 볼 때 새로 깔 앱이 있으면 한 번만 알린다. 그 뒤에는 설정의 단추로 깐다. */
export function watchPhoneInstall(busy: () => boolean): () => void {
  if (!supported()) return () => undefined;
  let stopped = false;
  let checking = false;
  async function check() {
    if (checking || !isAppVisible() || busy()) return;
    checking = true;
    try {
      const latest = needed(await queryClient.fetchQuery(installRead()));
      if (!latest || (await SecureStore.getItemAsync(ASKED_KEY)) === latest.runtime) return;
      // 묻는 사이에 앱을 떠났거나 전화가 왔으면 다음에 볼 때 알린다.
      if (stopped || !isAppVisible() || busy()) return;
      await SecureStore.setItemAsync(ASKED_KEY, latest.runtime);
      Alert.alert(
        "새 앱을 한 번 깔아 주세요",
        "이번에는 앱을 새로 깔아야 새 기능이 나와요. 받은 파일을 열고 설치를 누르면 돼요. 대화와 설정은 그대로 남아요.",
        [
          { text: "나중에", style: "cancel" },
          { text: "받기", onPress: () => openPhoneInstall(latest) },
        ],
      );
    } catch {
      // 로그인 전이거나 서버에 닿지 않으면 다음에 볼 때 다시 묻는다.
    } finally {
      checking = false;
    }
  }
  void check();
  const unsubscribe = subscribeAppState((state) => {
    if (state === "active") void check();
  });
  return () => {
    stopped = true;
    unsubscribe();
  };
}
