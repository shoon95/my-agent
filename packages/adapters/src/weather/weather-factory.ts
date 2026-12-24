import { OpenMeteo } from "../providers/weather/open-meteo/open-meteo.js";

/** 이 서버가 쓰는 예보. 키가 필요 없어 따로 끄지 않으면 켜져 있다. */
export function createWeather(env: NodeJS.ProcessEnv = process.env): OpenMeteo | undefined {
  const kind = env.WEATHER_PROVIDER?.trim().toLowerCase() || "open-meteo";
  if (kind === "disabled") return undefined;
  if (kind !== "open-meteo") throw new Error("Unknown weather provider");
  return new OpenMeteo();
}
