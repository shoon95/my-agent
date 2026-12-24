import type { ConnectorTool } from "@rakazo/adapter-kit";
import { ContactsActions } from "@rakazo/contracts";
import * as z from "zod";

const descriptions: Record<keyof typeof ContactsActions, string> = {
  search_contacts:
    "Search the owner's contacts on the phone or Mac they are chatting from by name, email address or phone number. Search with the shortest part of the name, such as the given name alone, without a title or word ending. If nobody matches, try the full name once. Returns each match's name, organization, email addresses and phone numbers. When more than one person fits, ask the owner which one they mean.",
};

export const personalContactsTools: ConnectorTool[] = Object.entries(ContactsActions).map(
  ([name, schema]) => ({
    name,
    description: descriptions[name as keyof typeof ContactsActions],
    inputSchema: z.toJSONSchema(schema, { io: "input" }),
    readOnly: true,
  }),
);
