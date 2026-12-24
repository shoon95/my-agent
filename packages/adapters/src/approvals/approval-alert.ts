import type { BuiltinToolName } from "@rakazo/contracts";
import { isBuiltinToolName } from "@rakazo/contracts";
import type { PrismaClient } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";
import { CHECK_VIDEO } from "./approval-ask.js";

/** The built-in tools that ask, in Korean. One that is not here keeps the name its card had. */
const KOREAN_NAMES: Partial<Record<BuiltinToolName, string>> = {
  archive_bot: "봇 보관",
  attach_file: "파일 보내기",
  browser_act: "웹페이지에서 누르기·입력",
  claim_email_address: "봇 메일 주소 만들기",
  cloud_agent_cancel: "클라우드 에이전트 멈추기",
  cloud_agent_launch: "클라우드 에이전트 시작",
  cloud_agent_reply: "클라우드 에이전트에 답장",
  complete_reminder: "미리 알림 완료",
  computer_act: "봇 컴퓨터에서 누르기·입력",
  create_calendar_event: "일정 추가",
  create_child_routine: "다른 봇에게 자동 실행 맡기기",
  create_group: "그룹 만들기",
  create_note: "메모 만들기",
  create_reminder: "미리 알림 추가",
  create_space: "스페이스 만들기",
  delete_email: "메일 지우기",
  delete_shared_memory: "공유 기억 지우기",
  draft_mac_mail: "메일 초안 만들기",
  feedback: "피드백 보내기",
  forget_memory: "기억 지우기",
  forget_secret: "시크릿 지우기",
  generate_image: "이미지 만들기",
  generate_video: "동영상 만들기",
  paid_request: "유료 요청 보내기",
  place_call: "전화 걸기",
  remove_mcp_server: "MCP 서버 지우기",
  request_shared_time: "약속 시간 묻기",
  respond_agent_connection: "에이전트 연결에 답하기",
  save_page: "공유 페이지 바꾸기",
  schedule_create: "자동 실행 만들기",
  schedule_update: "자동 실행 바꾸기",
  secret_request: "시크릿으로 요청 보내기",
  send_email: "메일 보내기",
  send_mac_message: "메시지 보내기",
  service_call: "유료 서비스 쓰기",
  set_child_bot_model: "다른 봇의 모델 바꾸기",
  set_child_instructions: "다른 봇의 지침 바꾸기",
  set_phone_alarm: "알람 맞추기",
  shell: "명령 실행",
  skill_delete: "스킬 지우기",
  start_phone_timer: "타이머 시작",
  suggest_approval_rule: "승인 규칙 바꾸기",
  update_bot: "봇 설정 바꾸기",
  update_group: "그룹 바꾸기",
  user_computer_act: "내 컴퓨터에서 누르기·입력",
  user_computer_observe: "내 컴퓨터 화면 보기",
  user_computer_shell: "내 컴퓨터에서 명령 실행",
  web_fetch: "웹페이지 열기",
};

/**
 * The alert for a card that waits. It holds only the `action`, with no verb: the card's title can
 * name a recipient or subject, and a call can decline rather than allow, so both stay on the card.
 */
export async function approvalAlert(
  prisma: Pick<PrismaClient, "user">,
  userId: string,
  botName: string,
  toolName: string,
  action: string,
): Promise<{ title: string; body: string }> {
  const user = await bestEffort(
    "read the language of an approval alert",
    prisma.user.findUnique({ where: { id: userId }, select: { locale: true } }),
  );
  if (!user?.locale?.startsWith("ko")) return { title: `${botName} needs approval`, body: action };
  const known = isBuiltinToolName(toolName) ? KOREAN_NAMES[toolName] : undefined;
  const checks = toolName === "generate_video" && action === CHECK_VIDEO;
  const name = checks ? "동영상 진행 확인" : known;
  return { title: `${botName} 승인 요청`, body: name ?? action };
}
