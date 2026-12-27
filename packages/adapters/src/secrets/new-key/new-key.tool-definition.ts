import type { ConnectorTool } from "@rakazo/adapter-kit";
import { botSecretDestinationSchema } from "@rakazo/contracts";
import { z } from "zod";

export const SAVE_NEW_KEY = "save_new_key";

/** 봇이 자기 브라우저에서 만든 API 키를 보지 않고 저장하는 도구. */
export const saveNewKeyTool: ConnectorTool = {
  name: SAVE_NEW_KEY,
  description:
    "Press the button on the current page that creates or reveals an API key or access token, and save the new value for this bot and user without anyone seeing it. Use it instead of browser_act for that press, and before asking the user to paste a key: open the site's key page, let the user sign in with request_takeover if needed, fill in the key's name and choose the fewest permissions the task needs, then call this. The user approves each key on a card that shows the site and permissions. The page is closed afterwards.",
  inputSchema: {
    type: "object",
    properties: {
      ref: {
        type: "string",
        description: "The button's ref from browser_snapshot.",
      },
      credential: z.toJSONSchema(botSecretDestinationSchema(), { io: "input" }),
      permissions: {
        type: "string",
        maxLength: 500,
        description:
          "What the key can read, change or spend, and when it expires, as chosen on the page. Plain words in the user's language.",
      },
      starts_with: {
        type: "string",
        minLength: 2,
        maxLength: 40,
        description:
          "How this site's keys start, when the page shows more than one new value, such as an ID beside the secret.",
      },
    },
    required: ["ref", "credential", "permissions"],
    additionalProperties: false,
  },
};
