import type { CalendarResponse, ClockOperation } from "@rakazo/contracts";

const NOTHING_SET = {
  denied: "The phone has no clock app that takes this. Nothing was set.",
  cancelled: "Nothing was set.",
  unavailable:
    "Nothing was set. Android opens the clock only while this chat is open on the screen of the owner's Android phone. Ask the owner to keep it open and ask again.",
  unsupported:
    "Nothing was set. A one-time alarm rings the next time the phone's clock reaches that time, which is not on that date. phoneNow is the phone's own date and time: if the owner meant that next time, ask again with its date. Otherwise offer a calendar event.",
  expired:
    "The phone did not respond in time, so nothing was set. Ask the owner to open this chat on their Android phone and ask again.",
};

/**
 * Android reports no result for an alarm or timer, so no answer here says that one is set.
 * `repeated` is an answer to an earlier request of this run, given again.
 */
export function clockOutcome(
  { action }: ClockOperation,
  result: CalendarResponse,
  repeated = false,
) {
  if (result.status === "ok")
    return {
      status: repeated ? "already_sent" : "sent_to_clock_app",
      ...(result.data as object),
      note: repeated
        ? "This was already sent to the clock app earlier in this turn. This call sent nothing new."
        : action === "open_phone_clock"
          ? "The clock app was opened. Nothing was changed or deleted; the owner does that there."
          : "The phone passed this to its clock app, which does not report whether it was saved. Tell the owner you sent it and, for an alarm, the day and time it rings. Do not say it is confirmed.",
    };
  if (result.status === "uncertain")
    return {
      status: result.status,
      error:
        "It may already be in the clock app. Do not send it again. Tell the owner you could not confirm it and ask them to check the clock app.",
    };
  return { status: result.status, error: NOTHING_SET[result.status], phoneNow: result.detail };
}
