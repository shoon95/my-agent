// Only the current authorized chat request and its proposed public line belong here.
// Never fall back to sending the personal draft.
const privateText =
  /(?:비공개|개인(?:적|정보|용)|나만|나한테만|따로만|조용히|답(?:변|장)?\s*(?:하지\s*마|금지|필요\s*없)|공유하지|올리지|보내지|기밀|대외비|비밀|비번|인증|주소|주민번호|계좌|급여|연봉|결제|연락처|전화번호|여권|진단|환자|암호|토큰|접근키|password|private|secret|confidential|credential|api[\s_-]*key|token|don't (?:reply|post)|do not (?:reply|post)|@|https?:|www\.|(?:\d[\s().-]*){6})/iu;
export function meetingReply(request: string, route: unknown, line: unknown) {
  const input = request.normalize("NFKC").replace(/\p{Cf}/gu, "");
  if (privateText.test(input)) return null;
  if (route === "ack") return "요청하신 초안을 모아에 정리했어요.";
  if (route !== "brief" || typeof line !== "string") return null;
  const value = line.normalize("NFKC").trim();
  if (
    !value ||
    value.length > 160 ||
    privateText.test(value) ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>[\]{}\\\x60]|[a-z0-9-]+\.[a-z]{2,}\b/iu.test(
      value,
    )
  )
    return null;
  return value;
}
