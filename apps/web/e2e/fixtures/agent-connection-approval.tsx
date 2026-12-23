import { I18nProvider } from "@lingui/react";
import { createRoot } from "react-dom/client";
import { buildApprovalAskBlock } from "../../../../packages/adapters/src/approvals/approval-ask";
import { AskCard } from "../../src/components/messages/AskCard";
import { bootstrapI18n, i18n } from "../../src/lib/locale/i18n";
import "../../src/styles.css";

const query = new URLSearchParams(location.search);
const connection = buildApprovalAskBlock(
  "fixture-effect",
  "respond_agent_connection",
  {
    accept: query.get("decision") !== "decline",
    connection_id: "fixture-request",
    connection_version: 1,
    requester_name: "Helper",
    requester_address: "+15551234567",
    requester_provider: "sendblue",
  },
  [],
);

const events = Array.from({ length: 10 }, (_, day) => `tools.calendar.listUpcomingEvents${day}`);
const send = {
  recipient_address: "sam@example.test",
  reply_address: "team@example.test",
  attached_file_name: "Workshop notes.txt",
  body: "The workshop starts at ten on Friday.\nPlease bring a sketch.",
};
const calls = [...events.map((path) => ({ path })), { path: "tools.mail.sendEmail", input: send }];
const approvalScope = { connectionId: "1", connectionName: "Tools", resolve: async () => ({}) };
const batch = { items: "calls", action: "path", arguments: "input", approvalScope };
const block = query.has("batch")
  ? buildApprovalAskBlock("fixture-effect", "call", { calls }, [], { batch })
  : connection;

if (block.kind !== "ask") throw new Error("Expected approval card");
void bootstrapI18n("en").then(() => {
  createRoot(document.getElementById("root")!).render(
    <I18nProvider i18n={i18n}>
      <main className="mx-auto max-w-xl p-6">
        <AskCard
          block={block}
          canAnswer
          canDismiss={false}
          onAnswer={async () => undefined}
          onDismiss={async () => undefined}
        />
      </main>
    </I18nProvider>,
  );
});
