import type { ConnectorTool } from "@rakazo/adapter-kit";
import type { CallingCode } from "@rakazo/core";
import { callableNumbersLabel } from "@rakazo/core";

/** `callingCodes` are the countries the deployment allows calls to. */
export function placeCallTool(callingCodes: readonly CallingCode[] = ["1"]): ConnectorTool {
  return {
    name: "place_call",
    description: `Phone a business or service for the user, such as customer support or their bank, to get something done. An AI voice agent makes the call: it navigates menus, waits on hold and talks to the person who answers, then you are woken with the outcome. Give it only the facts it may say; it asks the user in this chat for anything else. The user approves every call. Only ${callableNumbersLabel(callingCodes)} numbers. Never call a person who did not expect it, and never use it to call the user.`,
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: numberDescription(callingCodes) },
        name: {
          type: "string",
          description: 'Who is being called, e.g. "Acme Bank support". Max 80 chars.',
        },
        goal: {
          type: "string",
          description:
            "What the call must achieve and what counts as done, in plain words. Max 600 chars.",
        },
        facts: {
          type: "array",
          description:
            "Everything the call agent may tell them, such as the account holder's name or an order number. Never passwords, PINs or one-time codes. At most 12.",
          items: {
            type: "object",
            properties: {
              label: { type: "string", description: "Max 60 chars." },
              value: { type: "string", description: "Max 200 chars." },
            },
            required: ["label", "value"],
          },
        },
        language: {
          type: "string",
          description: `Language to speak when not the user's, e.g. Spanish.${callingCodes.includes("82") ? " Calls to South Korea are in Korean unless you set another." : ""}`,
        },
      },
      required: ["to", "name", "goal"],
    },
  };
}

function numberDescription(callingCodes: readonly CallingCode[]): string {
  if (!callingCodes.includes("82")) return "The number to call, e.g. +1 800 555 0123.";
  const korean =
    "The number to call. South Korean numbers as they are dialed there or with +82, e.g. 02-2000-0000. Prefer the business's area code number: 1588-type nationwide numbers may not connect from abroad, and 050 numbers cannot be called.";
  return callingCodes.includes("1")
    ? `${korean} US and Canadian numbers need +1, e.g. +1 800 555 0123.`
    : korean;
}
