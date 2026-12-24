/** 이용 조건이 자료를 보여 주는 곳마다 이 링크를 요구한다: https://open-meteo.com/en/licence */
export const WEATHER_SOURCE =
  "Weather data by [Open-Meteo.com](https://open-meteo.com/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)";

export const OWNERS_POSITION = "Where the owner is, by get_current_location in this run";
export const PASSED_POSITION = "The coordinates you passed, rounded to about 1 km";

export const WEATHER_OFF = "Weather forecasts are turned off on this server.";
export const WEATHER_ARGS_ERROR =
  "Pass exactly one of: place, in English letters, such as Gwangju, Gyeonggi-do; here as true; or latitude and longitude together. days is 1 to 13.";
export const NO_POSITION =
  "This run has no position. Call get_current_location first, or ask which city to use and pass it as place.";
export const USE_HERE =
  "Do not pass coordinates here, nor a place with numbers in it. For where the owner is, pass here as true.";

const NO_ANSWER =
  "The weather service gave no usable answer. Say the forecast could not be read just now. Do not guess the weather.";
export const WEATHER_FAILURES = {
  unavailable: NO_ANSWER,
  key: NO_ANSWER,
  limit:
    "The weather service is at its request limit. Say the forecast cannot be read for now, and do not call again in this turn.",
};

export const NO_SUCH_PLACE =
  "The weather service knows no place by that name. Try its usual English spelling or the city it is in, or check the name with the user.";
export const CHOOSE_PLACE =
  "Several places match. Ask the user which one, by its region or country, then call again with that whole line as place.";
export const PLACE_ELSEWHERE =
  "No place by that name is in that region. Check these with the user, then call again with the whole line as place.";
