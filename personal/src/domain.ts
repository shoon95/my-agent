import { googleMeetLink } from "../../packages/adapters/src/providers/meeting-link/google-meet/google-meet-link";
import {
  MeetingStatusSchema,
  canLeaveMeeting,
} from "../../packages/contracts/src/meetings/meetings";
import { stripDirectionalControls } from "../../packages/core/src/messages/text-safety";
import { nextCronDate } from "../../packages/core/src/routines/schedule";
export { canLeaveMeeting, stripDirectionalControls };
export class Problem extends Error {}
/** 금융과 인증에 쓰는 말. 이런 글은 저장하지도 모델에 보내지도 않는다. */
export const restricted =
  /(?:인증|일회용|비밀.?번호|결제|승인번호|송금|은행|이체|잔액|출금|입금|체크카드|신용|카드사|금융|증권|대출|보험|비밀번호|보안.?코드|otp|passcode|password|verif(?:y|ication)|one.time|security code|bank|payment|credit card|debit card|transaction|\d{4,8}\s*(?:입니다|번\b)|(?:\d[- ]?){8,})/i;
export function clean(value: unknown, max = 500) {
  if (typeof value !== "string")
    throw new Problem("입력 내용을 확인해 주세요.");
  const s = stripDirectionalControls(value).replace(/\0/g, "").trim();
  if (!s || s.length > max)
    throw new Problem("빈칸이나 너무 긴 입력을 확인해 주세요.");
  return s;
}
export function meetLink(input: unknown) {
  const url = URL.parse(clean(input, 2048));
  const meeting =
    url?.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.port &&
    googleMeetLink(url);
  if (!meeting)
    throw new Problem("Google Meet의 전체 회의 링크를 입력해 주세요.");
  return meeting.url;
}
export function approval(value: unknown) {
  if (value !== true)
    throw new Problem("참가자 동의와 분석 허용을 확인해 주세요.");
}
export function botBody(link: string, id: string, proactive = false) {
  return {
    meeting_url: meetLink(link),
    bot_name: "회의 기록 비서 · 녹화 중",
    deduplication_key: id,
    transcription_settings: proactive
      ? {
          enabled: true,
          meeting_closed_captions: { google_meet_language: "ko-KR" },
        }
      : { enabled: false },
    recording_settings: {
      format: "mp4",
      view: "speaker_view_no_sidebar",
      resolution: "720p",
    },
    automatic_leave_settings: {
      waiting_room_timeout_seconds: 300,
      only_participant_in_meeting_timeout_seconds: 60,
      max_uptime_seconds: 7000,
    },
  };
}
export function observe(bot: { state: string; recording_state?: string }) {
  let status: string;
  switch (bot.state) {
    case "ready":
    case "joining":
    case "staged":
    case "connecting":
      status = "joining";
      break;
    case "waiting_room":
      status = "waiting";
      break;
    case "joined_recording":
    case "connected":
    case "joining_breakout_room":
    case "leaving_breakout_room":
    case "joined_not_recording":
    case "joined_recording_paused":
      status = "joined";
      break;
    case "leaving":
    case "disconnecting":
    case "post_processing":
      status = "leaving";
      break;
    case "ended":
      status =
        bot.recording_state === "complete"
          ? "processing"
          : bot.recording_state === "not_started" ||
              bot.recording_state === "failed"
            ? "ended"
            : "leaving";
      break;
    case "fatal_error":
    case "data_deleted":
      status = "failed";
      break;
    case "joined_recording_permission_denied":
      status = "joined";
      break;
    default:
      throw new Problem("회의 참가 상태를 다시 확인하고 있어요.");
  }
  return MeetingStatusSchema.parse(status);
}
export function nextReview(from: Date) {
  return nextCronDate("0 9,13,17,21 * * *", from, "Asia/Seoul").getTime();
}
export function review(items: { title: string; due: string }[], today: string) {
  const open = items.filter((t) => t.due && t.due <= today);
  return open.length
    ? "오늘까지 확인할 할 일이 " +
        open.length +
        "개 있어요.\n\n" +
        open
          .slice(0, 8)
          .map((t) => "- " + t.title + " · " + t.due)
          .join("\n")
    : null;
}
export function extension(filename: string) {
  const ext = filename
    .toLowerCase()
    .match(/\.(mp4|m4a|mov|mkv|webm|wav|mp3)$/)?.[1];
  if (!ext)
    throw new Problem(
      "MP4, MOV, WebM, MKV, MP3, M4A 또는 WAV 파일을 선택해 주세요.",
    );
  return ext;
}
export function storageURL(value: string) {
  const u = new URL(value);
  if (
    u.origin !== "http://storage:8333" ||
    u.username ||
    u.password ||
    !u.pathname.startsWith("/meetings/")
  )
    throw new Problem("녹화 저장소 주소를 확인해 주세요.");
  return u.pathname + u.search;
}
export const limit = 2 * 1024 ** 3;
export const jobTime = 240000;
export function validLease(row: any, token: string) {
  if (!row || row.lease !== token || !token || row.expires < Date.now())
    throw new Problem("작업이 이미 종료되었어요.");
  return row;
}
