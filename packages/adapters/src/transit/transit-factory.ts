import { SeoulBus } from "../providers/transit/seoul/seoul-bus.js";
import { SeoulSubway } from "../providers/transit/seoul/seoul-subway.js";

/** 이 서버가 볼 수 있는 도착 정보. 키를 넣은 것만 있고, 없는 것의 도구는 봇에게 주지 않는다. */
export type Transit = { bus?: SeoulBus; subway?: SeoulSubway };

export function createTransit(env: NodeJS.ProcessEnv = process.env): Transit {
  const bus = env.SEOUL_BUS_API_KEY?.trim();
  const subway = env.SEOUL_SUBWAY_API_KEY?.trim();
  return {
    ...(bus && { bus: new SeoulBus(bus) }),
    ...(subway && { subway: new SeoulSubway(subway) }),
  };
}
