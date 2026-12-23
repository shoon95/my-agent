import { expect, it } from "vitest";
import { mcpAccountLabel, mcpAccountName } from "./mcp-account-name.js";

const gmail = (name: string) => ({ name, endpoint: "https://gmailmcp.googleapis.com/mcp/v1" });
const other = (name: string) => ({ name, endpoint: "https://mcp.acme.example.test/mcp" });

it("reads the account name out of a known service's connection name", () => {
  expect(mcpAccountLabel(gmail("Gmail"))).toBeNull();
  expect(mcpAccountLabel(gmail("Gmail (회사)"))).toBe("회사");
  expect(mcpAccountLabel(gmail("우리 회사 메일"))).toBe("우리 회사 메일");
  expect(mcpAccountLabel(other("Acme (EU)"))).toBeNull();
});

it("names another account after the service, not after the account it was added from", () => {
  expect(mcpAccountName(gmail("Gmail"), "회사")).toBe("Gmail (회사)");
  expect(mcpAccountName(gmail("Gmail (개인)"), "회사")).toBe("Gmail (회사)");
  expect(mcpAccountName(gmail("우리 회사 메일"), "개인")).toBe("Gmail (개인)");
  expect(mcpAccountName(other("Acme (EU)"), "US")).toBe("Acme (EU) (US)");
  expect(mcpAccountName(other("a".repeat(120)), "b".repeat(60))).toHaveLength(120);
});
