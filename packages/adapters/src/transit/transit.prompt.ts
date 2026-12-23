export const TRANSIT_SOURCE = "서울특별시";

export const BUS_ARGS_ERROR = "Pass stop as a stop's name or 5-digit number, and route if known.";
export const SUBWAY_ARGS_ERROR = "Pass station as one station's name.";
export const TRANSIT_OFF = "Live arrivals are not set up on this server.";

export const TRANSIT_FAILURES = {
  unavailable:
    "The arrivals service gave no usable answer. Say the live times could not be read just now. It does not mean service has ended.",
  limit:
    "The arrivals service is at its request limit. Say the live times cannot be read for now, and do not call again in this turn.",
  key: "The arrivals service refused this server's key. Say the times cannot be read until whoever runs this server checks the key.",
};

export const NO_SUCH_STOP =
  "Seoul's bus system lists no stop with that name. Check the name with the user. If the stop is outside Seoul, say that area is not supported.";
export const NO_BUS_INFO =
  "The service answered, but gave no buses for this. The stop number may be wrong or outside Seoul, or no bus is reported now. Say the times are not known. Do not say service has ended or that the route does not stop there.";
export const NO_BUS_TIMES =
  "For a route with no buses listed, the service gave no arrival times. Say they are not known, not that service has ended.";
export const ROUTE_NOT_HERE =
  "That route does not stop here. Check the route or the stop with the user.";
export const CHOOSE_STOP =
  "Several stops match. Ask the user which one, by its direction or next stop, then call again with its number. Name a stop with no_live_data too, and say its times are not known now.";
export const TOO_MANY_STOPS =
  "Too many stops match. Ask the user for the full name or the 5-digit number on the stop's sign.";
export const NO_TRAINS =
  "The service answered, but has no trains for that station. Either no train is running there now, or the name is not a station in Seoul. Say both, and do not pick one.";
export const NO_FRESH_TRAINS =
  "The service answered, but every report is too old or unclear to use. Say there is no fresh data, not that service has ended.";
