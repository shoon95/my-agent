/** 저장된 세션 파일이 없어서(서버 이전·컨테이너 재생성 등) 이어 갈 수 없다는 오류인지 */
export function isMissingSession(e: Error): boolean {
  return /no conversation found|session[^\n]*not found|could not find session/i.test(e.message);
}

/** 봇 실행 오류를 사용자가 할 일이 보이는 문장으로 바꾼다. */
export function explainRunError(e: Error): string {
  if (/not logged in|\/login|authentication|invalid api key/i.test(e.message)) {
    return '서버가 Claude에 로그인되어 있지 않아요. 서버의 CLAUDE_CODE_OAUTH_TOKEN(맥에서 `claude setup-token`으로 발급)을 확인해 주세요.';
  }
  return `비서를 부르지 못했어요: ${e.message}`;
}
