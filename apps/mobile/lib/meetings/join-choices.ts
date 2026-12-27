import { createDevicePreference } from "../preferences/device-preference";

const names = ["proactive", "publicOffers"] as const;
type JoinChoices = Record<(typeof names)[number], boolean>;

/**
 * 마지막에 고른 제안 방식. 처음에는 나만 보는 제안만 켠다. 내가 주최하는 회의인지는 회의마다
 * 다르므로 기억하지 않는다. 남의 회의에서 그 주최자의 요청을 자동으로 처리하면 안 된다.
 */
export const joinChoices = createDevicePreference<JoinChoices>({
  key: "rakazo.meetingJoinChoices",
  parse(raw) {
    const on = raw?.split(",") ?? ["proactive"];
    return {
      proactive: on.includes("proactive"),
      publicOffers: on.includes("publicOffers"),
    };
  },
  serialize: (value) => names.filter((name) => value[name]).join(",") || "none",
});
