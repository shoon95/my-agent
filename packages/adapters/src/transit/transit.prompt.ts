export const TRANSIT_SOURCE = "서울특별시";

export const SUBWAY_ARGS_ERROR = "Pass station as one station's name.";
export const TRANSIT_OFF = "Live arrivals are not set up on this server.";

export const TRANSIT_FAILURES = {
  unavailable:
    "The arrivals service gave no usable answer. Say the live times could not be read just now. It does not mean service has ended.",
  limit:
    "The arrivals service is at its request limit. Say the live times cannot be read for now, and do not call again in this turn.",
  key: "The arrivals service refused this server's key. Say the times cannot be read until whoever runs this server checks the key.",
};

export const NO_TRAINS =
  "The service answered, but has no trains for that station. Either no train is running there now, or the name is not a station in Seoul. Say both, and do not pick one.";
export const NO_FRESH_TRAINS =
  "The service answered, but every report is too old or unclear to use. Say there is no fresh data, not that service has ended.";
