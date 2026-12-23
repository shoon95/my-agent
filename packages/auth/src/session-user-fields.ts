import { DEACTIVATED_AT_FIELD } from "./directory.js";

const read = { required: false, input: false, returned: true } as const;

export const SESSION_USER_FIELDS = {
  ...DEACTIVATED_AT_FIELD,
  labs: { type: "string[]", ...read },
  timezone: { type: "string", ...read },
  quietHoursStart: { type: "number", ...read },
  quietHoursEnd: { type: "number", ...read },
} as const;
