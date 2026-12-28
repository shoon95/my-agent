import type { ConnectorTool } from "@rakazo/adapter-kit";

export const SAVE_APP_REGISTRATION = "save_app_registration";

/** 봇이 자기 브라우저에서 채운 구글 앱 등록을 끝내고, 나온 값을 보지 않고 저장하는 도구. */
export const saveAppRegistrationTool: ConnectorTool = {
  name: SAVE_APP_REGISTRATION,
  description:
    "Finish registering this app with Google on the current Google Cloud page, so the user can connect Gmail, Calendar, Drive and other Google apps by signing in. Presses the button that creates the client and saves its ID and secret for the user without anyone seeing them. Fill in the page first as connect_app explains, but leave the agreement unticked: the user agrees on the approval card. The page is closed afterwards.",
  inputSchema: {
    type: "object",
    properties: {
      ref: {
        type: "string",
        description:
          "Ref from browser_snapshot of the button that creates the client, such as Create or Continue, or that adds a secret to it.",
      },
      agreement_ref: {
        type: "string",
        description: "Ref of the unticked agreement checkbox, when the page has one.",
      },
    },
    required: ["ref"],
    additionalProperties: false,
  },
};
