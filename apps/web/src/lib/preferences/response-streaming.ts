import { normalizeResponseStreamingPreference, RESPONSE_STREAMING_STORAGE_KEY } from "@rakazo/core";
import { createStoredPreference } from "./stored-preference";

/** 직접 고른 값이 먼저다. 고르지 않았으면 쓰는 대로 보여 준다. */
export const responseStreamingPreference = createStoredPreference({
  key: RESPONSE_STREAMING_STORAGE_KEY,
  parse: (raw) => normalizeResponseStreamingPreference(raw) === "on",
  serialize: (enabled) => (enabled ? "on" : "off"),
});
