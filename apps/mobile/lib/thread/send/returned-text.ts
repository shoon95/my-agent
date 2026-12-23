import { newClientId } from "@rakazo/core";
import { useEffect, useState } from "react";
import type { ComposerDraftScope } from "../../composer/composer-draft";
import { readComposerDraft, writeComposerDraft } from "../../composer/composer-draft";
import { useThreadFeedback } from "./thread-feedback";

/**
 * 끝난 대화에서 보내지 못한 글과 쓰다 만 글을 한 글로 모아 돌려준다. 대기열에서는 빼서, 없는 대화에
 * 다시 보내거나 로그아웃할 때 묻지 않게 한다. 보내는 중인 글이 있으면 결과가 올 때까지 `undefined`다.
 */
export function useReturnedText(id: string, scope: ComposerDraftScope | undefined) {
  const { unsentSends, discard } = useThreadFeedback(id, newClientId);
  const [text, setText] = useState<string>();
  const undelivered = unsentSends.filter((attempt) => attempt.acceptedSeq === undefined);
  const returned = undelivered.filter((attempt) => attempt.state !== "pending");
  const sending = returned.length < undelivered.length;
  // 입력칸은 내려가면서 쓰던 글을 적는다. 그 뒤에 읽어야 하므로 그리는 중에 읽지 않는다.
  useEffect(() => {
    // 보내는 중인 글이 있으면 보이기만 한다. 먼저 빼면 나중에 돌아온 글과 차례가 바뀐다.
    // 같은 대화를 연 화면이 둘이면 먼저 뺀 쪽만 적는다.
    const settled = sending ? returned : returned.filter(discard);
    const unsent = settled.map((attempt) => attempt.payload.displayText);
    const joined = [...unsent, readComposerDraft(scope).text].filter(Boolean).join("\n\n");
    if (scope && unsent.length && !sending) writeComposerDraft(scope, joined, []);
    setText(sending && !joined ? undefined : joined);
  }, [returned.map((attempt) => attempt.clientNonce).join(), sending]);
  return text;
}
