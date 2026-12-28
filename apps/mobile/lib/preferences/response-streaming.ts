import type { Me } from "@rakazo/contracts";
import type { ResponseStreamingPreference } from "@rakazo/core";
import {
  normalizeResponseStreamingPreference,
  RESPONSE_STREAMING_STORAGE_KEY,
  responseStreamingEnabled,
} from "@rakazo/core";
import { createDevicePreference } from "./device-preference";

export type { ResponseStreamingPreference };

const preference = createDevicePreference<ResponseStreamingPreference>({
  key: RESPONSE_STREAMING_STORAGE_KEY,
  // 기기에 저장한 값을 읽기 전에는 가린다. 끈 사람에게 쓰는 중인 답이 잠깐 비치지 않는다.
  initialValue: "off",
  parse: normalizeResponseStreamingPreference,
  serialize: (value) => value,
});

export const loadResponseStreamingPreference = preference.load;
export const setResponseStreamingPreference = preference.set;
export const subscribeResponseStreaming = preference.subscribe;
export const getCachedResponseStreamingPreference = preference.get;

export function getCachedResponseStreamingEnabled(): boolean {
  return responseStreamingEnabled(getCachedResponseStreamingPreference());
}

/**
 * 계정에 저장한 선택. 계정을 아직 읽지 못했으면 false다. 직접 끈 사람에게 쓰는 중인 답이 잠깐 보였다가
 * 사라지지 않는다. 고른 적이 없으면 비어 있어 기기의 값을 따른다.
 */
export function accountStreamReplies(
  me: Pick<Me, "chatPreferences"> | undefined,
): boolean | null | undefined {
  return me ? me.chatPreferences?.streamReplies : false;
}
