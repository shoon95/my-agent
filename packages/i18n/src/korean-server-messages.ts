import { i18n } from "@lingui/core";

/** 서버가 영어로만 답하는 오류 가운데 한 사람이 앱을 쓰면서 만날 수 있는 것. 왼쪽은 서버가 보내는 글과
 * 똑같아야 한다(시험이 확인한다). 여기 없는 오류는 받은 그대로 보인다. */
export const KOREAN_SERVER_MESSAGES: Readonly<Record<string, string>> = {
  "A skill with that name already exists.": "같은 이름의 스킬이 이미 있어요.",
  "An MCP server with that name already exists.": "같은 이름의 MCP 서버가 이미 있어요.",
  "Avatar changed. Open the editor again.": "그사이 그림이 바뀌었어요. 편집기를 다시 열어 주세요.",
  "Bot not found.": "봇을 찾을 수 없어요.",
  "Builtin and plugin skills are read-only.": "기본 스킬과 플러그인 스킬은 고칠 수 없어요.",
  "Calendar is not enabled for this account":
    "캘린더가 꺼져 있어요. 설정의 실험실에서 켤 수 있어요.",
  "Calendar scheduling is unavailable in this Space.": "여기서는 일정을 잡을 수 없어요.",
  "Collections is not enabled for this account":
    "CRM이 꺼져 있어요. 설정의 실험실에서 켤 수 있어요.",
  "Computer is busy": "컴퓨터가 다른 일을 하고 있어요. 잠시 뒤 다시 해 주세요.",
  "Connect a calendar first.": "캘린더를 먼저 연결해 주세요.",
  "Connect a voice provider first.": "음성 서비스를 먼저 연결해 주세요.",
  "Connection not found": "연결을 찾을 수 없어요.",
  "Enter a valid cron expression.": "반복 시간을 다시 확인해 주세요.",
  "Label name must be between 1 and 60 characters": "라벨 이름은 1자에서 60자까지 쓸 수 있어요.",
  "Mail is not enabled for this account": "메일이 꺼져 있어요. 설정의 실험실에서 켤 수 있어요.",
  "Meeting not found.": "회의를 찾을 수 없어요.",
  "Meetings are unavailable.": "지금은 회의 기능을 쓸 수 없어요.",
  "Message not found.": "메시지를 찾을 수 없어요.",
  "Model credentials changed; retry.": "모델 연결이 바뀌었어요. 다시 해 주세요.",
  "Model settings changed. Try again.": "모델 설정이 바뀌었어요. 다시 해 주세요.",
  "Nothing to speak.": "읽을 글이 없어요.",
  "Phone calls are unavailable.": "지금은 전화를 쓸 수 없어요.",
  "Pick a model for this routine first": "이 자동 실행에 쓸 모델을 먼저 골라 주세요.",
  "Pick a time within the next year": "1년 안의 시간을 골라 주세요.",
  "Plugin changed. Reload and try again": "플러그인이 바뀌었어요. 다시 열어서 해 주세요.",
  "Plugin is not installed": "설치하지 않은 플러그인이에요.",
  "Plugin or skill is already installed": "이미 설치한 플러그인이나 스킬이에요.",
  "Recording is empty.": "녹음된 소리가 없어요.",
  "Release the computer first": "컴퓨터 조작을 먼저 끝내 주세요.",
  "Skill description is required.": "스킬 설명을 써 주세요.",
  "Skill name is required.": "스킬 이름을 써 주세요.",
  "Skill name must be at most 80 characters.": "스킬 이름은 80자까지 쓸 수 있어요.",
  "Start the calendar sign-in again.": "캘린더 로그인을 다시 시작해 주세요.",
  "Start the computer first.": "컴퓨터를 먼저 켜 주세요.",
  "Stop the bot first": "봇이 하는 일을 먼저 멈춰 주세요.",
  "Take control first.": "컴퓨터 조작을 먼저 넘겨받아 주세요.",
  "Temporary chats don't take files.": "임시 대화에는 파일을 붙일 수 없어요.",
  "That bot no longer exists.": "없어진 봇이에요.",
  "That request was already reviewed.": "이미 답한 부탁이에요.",
  "That request was withdrawn.": "취소된 부탁이에요.",
  "That voice is not available.": "쓸 수 없는 목소리예요.",
  "The call has ended.": "전화가 끝났어요.",
  "The date must be in the future.": "앞으로 올 날짜를 골라 주세요.",
  "The login was not saved.": "로그인을 저장하지 못했어요.",
  "The meeting provider is unavailable.": "지금은 회의 서비스에 연결할 수 없어요.",
  "The meeting transcript is unavailable.": "지금은 이 회의의 대화 기록을 볼 수 없어요.",
  "The model settings changed. Try again.": "모델 설정이 바뀌었어요. 다시 해 주세요.",
  "The page changed. Reopen it before running a routine.":
    "페이지가 바뀌었어요. 다시 연 뒤에 실행해 주세요.",
  "This URL did not answer as an MCP server":
    "이 주소에서 MCP 서버 응답을 받지 못했어요. 주소를 확인하고 다시 해 주세요.",
  "This bot has already been sent to that meeting.": "이 봇은 그 회의에 이미 보냈어요.",
  "This bot is no longer available.": "이제 쓸 수 없는 봇이에요.",
  "This bot is no longer in the group.": "이 봇은 이제 그룹에 없어요.",
  "This bot's memory is full. Make room, then approve.":
    "봇의 기억이 가득 찼어요. 자리를 비운 뒤 승인해 주세요.",
  "This calendar is disconnecting.": "캘린더 연결을 끊고 있어요.",
  "This calendar meeting is no longer available.":
    "이 회의는 이제 고를 수 없어요. 회의 목록을 다시 열어 주세요.",
  "This call has ended.": "전화가 끝났어요.",
  "This connection changed. Try again.": "연결이 바뀌었어요. 다시 해 주세요.",
  "This integration is not available.": "지금은 쓸 수 없는 연동이에요.",
  "This meeting platform is unavailable.": "이 회의 서비스에는 들어갈 수 없어요.",
  "This plugin is already installed": "이미 설치한 플러그인이에요.",
  "This provider isn't available here.": "여기서는 쓸 수 없는 서비스예요.",
  "This routine can't use your computer.": "이 자동 실행은 내 컴퓨터를 쓸 수 없어요.",
  "This server changed. Reopen it to edit tool access.":
    "서버가 바뀌었어요. 다시 연 뒤에 도구 권한을 고쳐 주세요.",
  "The sign-in address does not match this server's configuration.":
    "지금 연 주소에서는 앱 로그인을 할 수 없어요. 폰 앱에서 연결하거나, 평소 쓰는 앱 주소로 다시 열어 주세요.",
  "This service only lets apps it has approved sign in.":
    "이 서비스는 미리 허락한 앱만 연결을 받아요. 대신 대화에서 할 일을 말해 주세요. 봇이 웹사이트를 열어 직접 할게요.",
  "This sign-in expired. Start it again.": "로그인 시간이 지났어요. 다시 시작해 주세요.",
  "This skill changed. Reload and try again.": "스킬이 바뀌었어요. 다시 열어서 해 주세요.",
  "This transcript couldn’t be read.": "대화 기록을 읽지 못했어요.",
  "Thread not found": "대화를 찾을 수 없어요.",
  "Tool settings changed. Try again.": "도구 설정이 바뀌었어요. 다시 해 주세요.",
  "Translation is unavailable.": "지금은 통역을 쓸 수 없어요.",
  "Try again in a moment.": "잠시 뒤 다시 해 주세요.",
  "Try again shortly.": "잠시 뒤 다시 해 주세요.",
  "Unpin a message before adding another.": "고정한 메시지를 하나 풀고 다시 해 주세요.",
  "Use a public GitHub repository": "공개된 GitHub 저장소 주소를 넣어 주세요.",
};

/** 한국어 화면에서만 바꾼다. 모르는 글이면 `undefined`. */
export function koreanServerMessage(message: string): string | undefined {
  const said = message.trim();
  return i18n.locale === "ko" && Object.hasOwn(KOREAN_SERVER_MESSAGES, said)
    ? KOREAN_SERVER_MESSAGES[said]
    : undefined;
}
