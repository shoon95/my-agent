import type { MessageBlock } from "@rakazo/contracts";
import { approvalRedoState } from "@rakazo/core";
import { redoApprovalLabel, redoneApprovalLabel } from "@rakazo/i18n/approval-action";
import { typeScale } from "@rakazo/ui-tokens";
import { useState } from "react";
import { Alert, Text, View } from "react-native";
import { errorText } from "../../lib/api/user-error";
import type { ApprovalTarget } from "../../lib/cards/answer-approval";
import { useMobileTokens } from "../../lib/native/native";
import { useSave } from "../../lib/query/query";
import { useThreadReadOnly } from "../../lib/thread/thread-read-only";
import { NativeActionButton } from "../native/native-action-button";

/** Under an approval nobody answered in time: asks for its action again, once, in a new run. */
export function ApprovalRedo({
  block,
  viewerId,
  target,
  messageId,
}: {
  block: Extract<MessageBlock, { kind: "ask" }>;
  viewerId: string | undefined;
  target: ApprovalTarget;
  messageId: string;
}) {
  const tokens = useMobileTokens();
  const readOnly = useThreadReadOnly();
  // The card's own update follows over the live connection, which may be down.
  const [started, setStarted] = useState<string>();
  const state =
    started && started === block.approvalEffectId ? "done" : approvalRedoState(block, viewerId);
  const redo = useSave({
    save: (_, send) =>
      send("threads/redoApproval", { ...target, messageId, text: redoApprovalLabel() }),
    onSaved: () => setStarted(block.approvalEffectId),
    onFailed: (error) => Alert.alert(errorText(error)),
  });
  if (state === "done")
    return (
      <Text style={{ color: tokens.mutedForeground, ...typeScale.secondary }}>
        {redoneApprovalLabel()}
      </Text>
    );
  // A linked team chat has no way to ask again.
  if (!state || readOnly || "externalConversationId" in target) return null;
  return (
    <View style={{ alignItems: "flex-start" }}>
      <NativeActionButton
        label={redoApprovalLabel()}
        prominence="secondary"
        size="compact"
        disabled={redo.pending}
        onPress={() => redo.run()}
      />
    </View>
  );
}
