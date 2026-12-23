import type { ConnectorTool } from "@rakazo/adapter-kit";
import { MatchRequest } from "@rakazo/contracts";
import { z } from "zod";

export const REQUEST_SHARED_TIME = "request_shared_time";

const { fromDay, days, minutes } = MatchRequest.shape;

/** 고를 수 있는 값은 폰이 서버에 보내는 부탁과 같다. */
export const sharedTimeArgs = z.object({
  person: z.string().trim().min(1).max(100).describe("The name the user calls them by"),
  from_day: fromDay.describe("First day to look at, YYYY-MM-DD, from today to 30 days ahead"),
  days: days.describe("How many days in a row to look at"),
  minutes: minutes.describe("How long they meet"),
});

export const requestSharedTimeTool: ConnectorTool = {
  name: REQUEST_SHARED_TIME,
  description:
    "Ask a person the user connected in this app for a time that both are free. The user sees a card with who, which days and how long, and nothing is sent until they allow it. You never learn the times or the answer: the user follows the request in the app. Use it only when the user asks to find time with that person.",
  inputSchema: z.toJSONSchema(sharedTimeArgs, { io: "input" }),
  readOnly: false,
};
