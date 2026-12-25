/** 지시의 한 줄에 적는 이름. 줄바꿈이 남으면 읽는 쪽이 어디까지가 이름인지 알 수 없다. */
export function promptName(name: string): string {
  return name.replace(/[\r\n\u2028\u2029]+/g, " ");
}

export function escapePromptData(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** Text a model copied out of escaped prompt data, back as it was stored. */
export function unescapePromptData(value: string): string {
  return value.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}
