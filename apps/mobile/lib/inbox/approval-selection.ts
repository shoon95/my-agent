import { plural, t } from "@lingui/core/macro";
import type { ApprovalAnswerOutcome, PendingApproval, WaitingApproval } from "@rakazo/contracts";
import { CARD_NOT_WAITING_ERROR, truncatePlainText } from "@rakazo/core";
import { wordAsk } from "@rakazo/i18n/approval-card";
import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { Alert, BackHandler, Keyboard } from "react-native";
import { formatApprovalAnswer } from "../../components/cards/SettledApprovalRow";
import { errorText } from "../api/user-error";
import { askActionLabel } from "../cards/ask-action-label";
import { plainAskTitle } from "../cards/ask-title";
import { dateLocaleForUi } from "../i18n/i18n";
import { hapticSuccess } from "../native/haptics";
import { useConfirmationGuard } from "../native/use-confirmation-guard";
import { refreshRpcQueries, useSave } from "../query/query";
import { dropWaitingApprovals, pendingApprovalTarget } from "./pending-approvals";

type Answer = "allow" | "deny";
/** What each picked card's digest was when it was picked, by message id. */
type Picked = ReadonlyMap<string, string>;

/** The server takes seconds over a full list, and up to 20 more over a chat that is busy. */
const ANSWER_TIMEOUT_MS = 60_000;

/** The words of the button on the card itself. */
export function answerLabel(answer: Answer): string {
  return askActionLabel({ id: answer, label: "" }, { approval: true });
}

/** Which bot asks to do what, then each part of what its card shows on a marked line of its own. */
export function approvalText({ bot, message }: PendingApproval): string {
  const [ask] = message.blocks;
  if (ask?.kind !== "ask") return bot.name;
  const card = wordAsk(ask, dateLocaleForUi());
  const draft: { to?: string; subject?: string; body?: string } = card.outgoingDraft?.values ?? {};
  // An indented line goes on with the part before it.
  const parts = [...(card.detail ?? "").split(/\n(?!\s)/), draft.to, draft.subject, draft.body];
  const shown = parts.map((part) => oneLine(part ?? "")).filter(Boolean);
  // Only the first line has no mark, so a bot's name cannot open with one.
  const asks = oneLine(`${bot.name}: ${plainAskTitle(card.text ?? "")}`).replace(/^[•\s]+/, "");
  return [asks, ...shown.map((part) => `• ${part}`)].join("\n");
}

/** A line break in a name or a value would read as one more card. JavaScript's \s lacks U+0085. */
const oneLine = (text: string) => text.replace(/[\s\u0085]+/g, " ").trim();

/** The cards with an empty line between them, each cut to `max` characters. */
function listed(cards: PendingApproval[], max = Number.POSITIVE_INFINITY): string {
  return cards
    .map(approvalText)
    .map((text) => (text.length > max ? `${truncatePlainText(text, max)}…` : text))
    .join("\n\n");
}

function leftOutReason(outcome: Exclude<ApprovalAnswerOutcome, "done">): string {
  if (outcome === "changed") return t`Changed after you selected it`;
  if (outcome === "single") return t`Can only be allowed one at a time`;
  if (outcome === "failed") return t`Could not submit answer`;
  return errorText(CARD_NOT_WAITING_ERROR);
}

/** Each reason a card was left out, once, with how many it holds. */
function leftOutReasons(outcomes: ApprovalAnswerOutcome[]): string {
  const counts = new Map<string, number>();
  for (const outcome of outcomes) {
    if (outcome === "done") continue;
    const reason = leftOutReason(outcome);
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts].map(([reason, count]) => `${reason} (${count})`).join("\n");
}

/** Picking several waiting cards and answering them with one press, once it is confirmed. */
export function useApprovalSelection(cards: WaitingApproval[]) {
  const [picked, setPicked] = useState<Picked | null>(null);
  if (picked && !cards.length) setPicked(null);
  // A card that left is no longer picked, and neither is one that shows something else by now.
  const chosen = picked
    ? cards.filter(({ message, digest }) => picked.get(message.id) === digest)
    : [];
  const beginConfirm = useConfirmationGuard();
  const { run, pending } = useSave({
    save: async (input: { answer: Answer; cards: WaitingApproval[] }, send) => {
      const sent = input.cards.map((card) => ({
        target: pendingApprovalTarget(card),
        runId: card.message.runId!,
        messageId: card.message.id,
        digest: card.digest,
      }));
      try {
        const { results } = await send(
          "runs/answerApprovals",
          { answer: input.answer, cards: sent },
          { timeoutMs: ANSWER_TIMEOUT_MS },
        );
        const over = results.filter(({ outcome }) => outcome === "done" || outcome === "settled");
        dropWaitingApprovals(over.map(({ messageId }) => messageId));
        return results.map(({ outcome }) => outcome);
      } finally {
        // Without a reply too, so another press sends only what still waits.
        await refreshRpcQueries("runs/approvals");
      }
    },
    onSaved: (outcomes, { answer }) => {
      const done = outcomes.filter((outcome) => outcome === "done").length;
      if (done === outcomes.length) {
        setPicked(null);
        return hapticSuccess();
      }
      const title = `${formatApprovalAnswer(answer, undefined, true)} ${done}/${outcomes.length}`;
      Alert.alert(title, leftOutReasons(outcomes));
    },
    onFailed: (error) => Alert.alert(t`Could not submit answer`, errorText(error)),
  });

  const picking = picked !== null;
  useFocusEffect(
    useCallback(() => {
      if (!picking || pending) return;
      const back = BackHandler.addEventListener("hardwareBackPress", () => {
        setPicked(null);
        return true;
      });
      return () => back.remove();
    }, [picking, pending]),
  );

  function answer(answer: Answer) {
    const alone = answer === "allow" ? chosen.filter(({ together }) => !together) : [];
    // Only to find them on the screen: nothing is allowed from here.
    if (alone.length) return Alert.alert(leftOutReason("single"), listed(alone, 300));
    const confirmation = beginConfirm();
    if (!confirmation) return;
    const count = chosen.length;
    Alert.alert(
      answer === "deny"
        ? t`${plural(count, { one: "Deny # request?", other: "Deny # requests?" })}`
        : `${answerLabel(answer)} (${count})`,
      answer === "allow" ? listed(chosen) : undefined,
      [
        { text: t`Cancel`, style: "cancel", onPress: confirmation.finish },
        {
          text: answerLabel(answer),
          style: answer === "deny" ? "destructive" : "default",
          onPress: () => {
            confirmation.finish();
            if (confirmation.current()) run({ answer, cards: chosen });
          },
        },
      ],
      { cancelable: true, onDismiss: confirmation.finish },
    );
  }

  return {
    picking,
    /** An older server gives no digest, and takes one answer at a time. */
    canPick: cards.length > 1 && cards.every(({ digest }) => digest),
    chosen,
    pending,
    start() {
      Keyboard.dismiss();
      setPicked(new Map());
    },
    cancel: () => setPicked(null),
    toggle(messageId: string) {
      const card = cards.find(({ message }) => message.id === messageId);
      setPicked((now) => {
        const next = new Map(now);
        if (card && now?.get(messageId) !== card.digest) return next.set(messageId, card.digest);
        next.delete(messageId);
        return next;
      });
    },
    toggleAll() {
      const all = cards.map(({ message, digest }) => [message.id, digest] as const);
      setPicked(new Map(chosen.length < cards.length ? all : []));
    },
    answer,
  };
}
