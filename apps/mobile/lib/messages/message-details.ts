import { t } from "@lingui/core/macro";
import type { TextLinks } from "@rakazo/chat-ui/native";
import type { MessageDetail } from "@rakazo/core";
import { findMessageDetails } from "@rakazo/core";
import { Alert } from "react-native";
import { openDialer, openMapApp, openNewCalendarEvent } from "../platform/open-url";
import { deviceTimeZone } from "../routines/routine";

/** What tapping each phone number, time, address or parcel number in a bot's message opens. */
export function messageTextLinks(text: string, sentAt: string, timeZone?: string): TextLinks {
  const clock = { sentAt: Date.parse(sentAt), now: Date.now(), timeZone };
  async function open(detail: MessageDetail, openLink: (url: string) => void) {
    switch (detail.kind) {
      case "phone":
        if (!(await openDialer(detail.number))) Alert.alert(t`Phone number`, detail.text);
        return;
      case "date": {
        const event = { title: detail.title, startDate: detail.startsAt, endDate: detail.endsAt };
        // A phone that has changed zones since would show another time than the message.
        if (deviceTimeZone() !== timeZone || !(await openNewCalendarEvent(event)))
          Alert.alert(t`New event`, detail.text);
        return;
      }
      case "address":
        if (!(await openMapApp(detail.text)))
          openLink(
            `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(detail.text)}`,
          );
        return;
      case "parcel":
        openLink(detail.url);
    }
  }
  return new Map(
    findMessageDetails(text, clock).map((detail) => [
      detail.text,
      (openLink) => void open(detail, openLink),
    ]),
  );
}
