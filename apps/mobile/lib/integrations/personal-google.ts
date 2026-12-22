import { MCP_SOURCE_PRESETS } from "@rakazo/core";
const descriptions: Record<string, string> = {
  gmail: "메일 읽기, 초안 작성과 전송",
  "google-calendar": "캘린더 목록 확인과 일정 관리",
  "google-drive": "파일 읽기와 선택한 파일 관리",
};
export const personalGoogle = MCP_SOURCE_PRESETS.flatMap((p) =>
  p.url && Object.hasOwn(descriptions, p.id)
    ? [{ ...p, url: p.url, detail: descriptions[p.id] }]
    : [],
);
export function googleService(id?: string) {
  return personalGoogle.find((p) => p.id === id);
}
