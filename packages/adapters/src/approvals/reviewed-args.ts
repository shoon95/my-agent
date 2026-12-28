import { SAVE_APP_REGISTRATION } from "../mcp/app-registration/app-registration.tool-definition.js";
import { prepareAppRegistration } from "../mcp/app-registration/save-app-registration.js";
import { preparePlaceCall } from "../runs/tools/run-tools-phone-calls.js";
import { prepareMailConnection } from "../secrets/new-key/connect-mail.js";
import { CONNECT_MAIL } from "../secrets/new-key/connect-mail.tool-definition.js";
import { SAVE_NEW_KEY } from "../secrets/new-key/new-key.tool-definition.js";
import { prepareNewKey } from "../secrets/new-key/save-new-key.js";

/** 승인 카드가 여기서 정한 요청을 보여 주고, 승인 뒤에는 그 요청을 그대로 실행하는 도구. */
export const REVIEWED_ARGS = new Map([
  ["place_call", preparePlaceCall],
  [SAVE_NEW_KEY, prepareNewKey],
  [CONNECT_MAIL, prepareMailConnection],
  [SAVE_APP_REGISTRATION, prepareAppRegistration],
]);
