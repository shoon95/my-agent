import { plural, t } from "@lingui/core/macro";
import { usePickedApprovals } from "@rakazo/chat-ui/hooks";
import type { PendingApproval, WaitingApproval } from "@rakazo/contracts";
import { previewLine, truncatePlainText } from "@rakazo/core";
import { leftOutReason, leftOutReasons } from "@rakazo/i18n/approval-action";
import { askSummary, wordAsk } from "@rakazo/i18n/approval-card";
import { usePreventRemove } from "expo-router";
import { Alert, Keyboard } from "react-native";
import { formatApprovalAnswer } from "../../components/cards/SettledApprovalRow";
import { errorText } from "../api/user-error";
import { askActionLabel } from "../cards/ask-action-label";
import { plainAskTitle } from "../cards/ask-title";
import { dateLocaleForUi } from "../i18n/i18n";
import { hapticSuccess } from "../native/haptics";
import { useConfirmationGuard } from "../native/use-confirmation-guard";
import { noteAllowedRuns, refusalOutcome } from "../personal-calendar/allowed-runs";
import { refreshRpcQueries, useSave } from "../query/query";
import { dropWaitingApprovals, pendingApprovalTarget } from "./pending-approvals";

type Answer = "allow" | "deny";

/** The server takes seconds over a full list, and up to 20 more over a chat that is busy. */
const ANSWER_TIMEOUT_MS = 60_000;

/** The words of the button on the card itself. */
export function answerLabel(answer: Answer): string {
  return askActionLabel({ id: answer, label: "" }, { approval: true });
}

/** Which bot asks where to do what, then each part of what its card shows on a marked line of its own. */
export function approvalText({ bot, chat, message }: PendingApproval): string {
  const [ask] = message.blocks;
  if (ask?.kind !== "ask") return bot.name;
  const card = wordAsk(ask, dateLocaleForUi());
  const draft: { to?: string; subject?: string; body?: string } = card.outgoingDraft?.values ?? {};
  // An indented line goes on with the part before it.
  const parts = [
    ...askSummary(ask, dateLocaleForUi()).split(/\n(?!\s)/),
    draft.to,
    draft.subject,
    draft.body,
  ];
  const shown = parts.map((part) => oneLine(part ?? "")).filter(Boolean);
  // Only the first line has no mark, so a bot's name cannot open with one.
  const names = chat.kind !== "bot" && chat.name ? `${bot.name}, ${chat.name}` : bot.name;
  // A direction mark in a name would turn the question after it around.
  const who = previewLine(oneLine(names));
  const asks = oneLine(`${who}: ${plainAskTitle(card.text ?? "")}`).replace(/^[•\s]+/, "");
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

/** Picking several waiting cards and answering them with one press, once it is confirmed. */
export function useApprovalSelection(cards: WaitingApproval[]) {
  const pick = usePickedApprovals(cards);
  const { picking, chosen, cancel } = pick;
  const beginConfirm = useConfirmationGuard();
  const { run, pending } = useSave({
    save: async (input: { answer: Answer; cards: WaitingApproval[] }, send) => {
      const sent = input.cards.map((card) => ({
        target: pendingApprovalTarget(card),
        runId: card.message.runId!,
        messageId: card.message.id,
        digest: card.digest,
      }));
      const settle = noteAllowedRuns(input.answer, input.cards);
      try {
        const { results } = await send(
          "runs/answerApprovals",
          { answer: input.answer, cards: sent },
          { timeoutMs: ANSWER_TIMEOUT_MS },
        );
        for (const { messageId, outcome } of results) settle(messageId, outcome);
        const over = results.filter(({ outcome }) => outcome === "done" || outcome === "settled");
        dropWaitingApprovals(over.map(({ messageId }) => messageId));
        return results.map(({ outcome }) => outcome);
      } catch (error) {
        for (const { messageId } of sent) settle(messageId, refusalOutcome(error));
        throw error;
      } finally {
        // Without a reply too, so another press sends only what still waits.
        await refreshRpcQueries("runs/approvals");
      }
    },
    onSaved: (outcomes, { answer }) => {
      const done = outcomes.filter((outcome) => outcome === "done").length;
      if (done === outcomes.length) {
        cancel();
        return hapticSuccess();
      }
      const title = `${formatApprovalAnswer(answer, undefined, true)} ${done}/${outcomes.length}`;
      Alert.alert(title, leftOutReasons(outcomes));
    },
    onFailed: (error) => Alert.alert(t`Could not submit answer`, errorText(error)),
  });

  // The back key, a swipe and the header's arrow end the picking; the next one leaves the screen.
  usePreventRemove(picking && !pending, ({ data, repeat }) => {
    cancel();
    if (!["GO_BACK", "POP"].includes(data.action.type)) repeat();
  });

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
    ...pick,
    pending,
    start() {
      Keyboard.dismiss();
      pick.start();
    },
    answer,
  };
}
