import type { ConnectorTool } from "@rakazo/adapter-kit";

export const CONNECT_MAIL = "connect_mail";

/** 봇이 자기 브라우저에서 만든 앱 비밀번호를 보지 않고 개인 비서의 메일 확인에 연결하는 도구. */
export const connectMailTool: ConnectorTool = {
  name: CONNECT_MAIL,
  description:
    "Connect the user's Naver Mail to their assistant, which then checks new mail through the day. Do the whole setup yourself in your browser; never send the user to a settings screen, and never ask them to make or type an app password. First turn on IMAP at https://mail.naver.com/ (환경설정 > POP3/IMAP 설정 > IMAP/SMTP 설정). Then open Naver's security settings at https://nid.naver.com/user2/help/myInfoV2?m=viewSecurity&lang=ko_KR, go to 2단계 인증 관리, choose 직접 입력 as the app password's kind and name it 모아 비서, but do not press the button that creates it: pass its ref here. This presses it, connects the mail with the new password without anyone seeing it, and closes the page. When Naver asks for the password, also a second time (비밀번호 재확인), type the login saved for https://nid.naver.com with browser_act fill_secret; if none is saved, ask once with a request_secret login card. Use request_takeover only for what a card cannot do, such as a CAPTCHA or approving 2단계 인증 on their phone. The user approves on a card.",
  inputSchema: {
    type: "object",
    properties: {
      ref: {
        type: "string",
        description: "The ref, from browser_snapshot, of the button that creates the app password.",
      },
      mail: {
        type: "string",
        maxLength: 65,
        description: "The signed-in account's address, such as name@naver.com.",
      },
    },
    required: ["ref", "mail"],
    additionalProperties: false,
  },
};
