import type { MessageBlock } from "@rakazo/contracts";
import { approvalRedoState } from "@rakazo/core";
import { redoApprovalLabel, redoneApprovalLabel } from "@rakazo/i18n/approval-action";
import { Button, toast } from "@rakazo/ui-web";
import { useState } from "react";
import type { ArtifactTarget } from "../../lib/pages/artifact-open";
import { useSave } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";
import { ChatCardStatus } from "./ChatCardStatus";

/** Under an approval nobody answered in time: asks for its action again, once, in a new run. */
export function ApprovalRedo({
  block,
  viewerId,
  target,
  messageId,
}: {
  block: Extract<MessageBlock, { kind: "ask" }>;
  viewerId: string | undefined;
  target: ArtifactTarget;
  messageId: string;
}) {
  // The card's own update follows over the live connection, which may be down.
  const [started, setStarted] = useState<string>();
  const state =
    started && started === block.approvalEffectId ? "done" : approvalRedoState(block, viewerId);
  const redo = useSave({
    save: (_, client) =>
      client.threads.redoApproval({ ...target, messageId, text: redoApprovalLabel() }),
    onSaved: () => setStarted(block.approvalEffectId),
    onFailed: (error) => toast.error(errorText(error)),
  });
  if (!state) return null;
  if (state === "done")
    return (
      <ChatCardStatus checked className="mt-1">
        {redoneApprovalLabel()}
      </ChatCardStatus>
    );
  return (
    <Button
      variant="outline"
      size="sm"
      className="mt-1"
      disabled={redo.pending}
      onClick={() => redo.run()}
    >
      {redoApprovalLabel()}
    </Button>
  );
}
