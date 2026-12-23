import { BOT_NAME_MAX_LENGTH } from "@rakazo/contracts";
import { displayName } from "../bots/display-name.js";
import { flatProductText } from "../messages/product-text.js";
import { sliceWellFormed } from "../primitives/slice-well-formed.js";

/** 연결한 사람에게 내가 붙이는 이름의 상한. 다듬은 뒤의 길이로 센다. */
export const PERSON_LABEL_MAX_LENGTH = 40;

/** 방향 글자와 줄바꿈을 뺀 한 줄. 글자도 숫자도 없으면 공간 이름처럼 비었다고 본다. */
export const personNameLine = (name: string) => displayName(flatProductText(name), "");

/**
 * 연결한 상대에게 보이는 계정 이름. 서버가 보내는 것과 앱이 "내 이름"으로 미리 보여 주는 것이 같다.
 * 이름 칸에 메일 주소를 넣은 계정도 있다. 주소는 상대에게 보내지 않는다.
 */
export function sharedAccountName(name: string): string {
  const shown = personNameLine(name);
  return /\S@\S/.test(shown) ? "" : sliceWellFormed(shown, BOT_NAME_MAX_LENGTH);
}
