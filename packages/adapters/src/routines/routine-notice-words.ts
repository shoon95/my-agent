import type { RoutineWatch } from "@rakazo/contracts";
import type { RunErrorRecovery } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { readsKorean } from "@rakazo/db";
import { bestEffort } from "@rakazo/logging";

/** 언어를 못 읽어도 안내는 나가야 한다. 그때는 영어로 쓴다. */
export async function ownerReadsKorean(prisma: PrismaClient, userId: string): Promise<boolean> {
  const korean = await bestEffort(
    "read the language of a routine notice",
    (async () => readsKorean(prisma, userId))(),
  );
  return korean ?? false;
}

const ASK_TO_FIX =
  '여기에 "다시 켜 줘"라고 답해 주세요. 무엇이 문제인지 살펴보고 고친 뒤 다시 켤게요.';

/** 확인하지 못한 까닭. 자세한 오류는 자동 실행의 마지막 확인 기록에 있고 봇이 그것을 읽는다. */
function koreanWatchFailure(watch: RoutineWatch | null): string {
  switch (watch?.kind) {
    case "command":
    case "files":
      return "제 컴퓨터에서 새 소식을 확인하는 중에 문제가 생겼어요.";
    case "http":
      return "지켜보던 주소에서 새 소식을 확인하지 못했어요.";
    case "restock":
      return "상품 페이지에서 재고나 가격을 확인하지 못했어요.";
    case "tool":
    case "mcp":
      return "연결한 앱에서 새 소식을 가져오지 못했어요.";
    case undefined:
      return "무엇을 지켜볼지 적어 둔 설정을 읽지 못했어요.";
  }
}

export function koreanWatchPaused(name: string, watch: RoutineWatch | null): string {
  return `**${name}** 자동 실행을 잠시 멈췄어요. ${koreanWatchFailure(watch)}\n\n${ASK_TO_FIX}`;
}

/** 시스템 안내는 꾸밈 없이 그대로 보이므로 이름을 따옴표로 묶는다. */
export function koreanWatchRetrying(name: string, watch: RoutineWatch): string {
  return `"${name}" 자동 실행: ${koreanWatchFailure(watch)} 계속 확인할게요.`;
}

export function koreanWatchQuiet(name: string, first: boolean): string {
  return `"${name}" 자동 실행: ${first ? "지켜보기 시작했어요." : "새 소식이 없어요."}`;
}

const KOREAN_RECOVERY: Partial<Record<RunErrorRecovery, string>> = {
  connection: " 설정의 AI 모델에서 연결을 확인해 주세요.",
  model: " 지금 고른 AI 모델을 쓸 수 없어요. 다른 모델로 바꿔 주세요.",
  plan: " 봇 컴퓨터를 쓸 수 있는 시간이 다 됐어요.",
};

export function koreanFailuresPaused(
  name: string,
  times: number,
  recovery: RunErrorRecovery | undefined,
): string {
  const hint = (recovery && KOREAN_RECOVERY[recovery]) ?? "";
  return `**${name}** 자동 실행을 잠시 멈췄어요. ${times}번 잇따라 실패했어요.${hint}\n\n${ASK_TO_FIX}`;
}
