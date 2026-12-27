import type { ConnectorTool } from "@rakazo/adapter-kit";
import { z } from "zod";

export const ATTEND_MEETING = "attend_meeting";

export const attendMeetingArgs = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("join"),
    link: z.string().max(2048).describe("The Google Meet link from the user's own message"),
  }),
  z.object({ action: z.enum(["leave", "status"]) }),
]);

export const ATTEND_MEETING_ARGS_ERROR =
  'Pass action, "join" with the Google Meet link, "leave" or "status". Zoom and Teams meetings cannot be joined.';
export const ATTEND_MEETING_NOT_SENT =
  "Not joined. The user's message neither has this link nor asks to join the one they sent before. Ask them to send the Google Meet link here.";
export const ATTEND_MEETING_NOT_ASKED =
  "Still in the meeting. The user's message does not ask to leave it. Ask them whether to leave.";
export const ATTEND_MEETING_FAILED =
  "The meeting assistant did not answer, so it is not known whether this was done. Check with status once before you try again.";

export const attendMeetingTool: ConnectorTool = {
  name: ATTEND_MEETING,
  description:
    'Send the user\'s meeting assistant into a Google Meet, take it out, or see how it is doing. It joins as a visible guest named "회의 기록 비서 · 녹화 중", records the call, and writes the minutes, decisions and tasks afterwards. When the user sends a Google Meet link, with or without other words, call join at once: do not ask first or send them to a settings screen, unless their message is plainly about something else, such as making an event with the link. After joining, tell the user in one or two sentences to admit it in Meet and that everyone there can see it is recording. It does not speak. Only one meeting at a time.',
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["join", "leave", "status"] },
      link: {
        type: "string",
        maxLength: 2048,
        description: "For join: the Google Meet link from the user's own message",
      },
    },
    required: ["action"],
  },
};
