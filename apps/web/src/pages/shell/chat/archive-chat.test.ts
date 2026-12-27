import { toast } from "@rakazo/ui-web";
import { beforeEach, expect, it, vi } from "vitest";
import { archiveChat } from "./archive-chat";

vi.mock("@rakazo/ui-web", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const client = {
  bots: {
    archive: vi.fn(async () => ({ ok: true })),
    restore: vi.fn(async () => ({ ok: true })),
    listArchived: vi.fn(async () => [{ id: "a" }]),
  },
  groups: {
    archive: vi.fn(async () => ({ ok: true })),
    restore: vi.fn(async () => ({ ok: true })),
    listArchived: vi.fn(async () => [
      { id: "g", archivedAt: null, members: [{ botId: "a" }, { botId: "b" }] },
    ]),
  },
};
const refresh = vi.fn(async () => {});
const archive = (target: Parameters<typeof archiveChat>[1]) =>
  archiveChat(client as never, target, refresh);
const shown = () =>
  vi.mocked(toast).mock.calls[0]![1] as unknown as {
    description?: string;
    action: { onClick: () => void };
  };

beforeEach(() => vi.clearAllMocks());

it("says which groups went with the bot and restores it", async () => {
  await archive({ bot: { id: "a", name: "여행" } });
  expect(shown().description).toContain("1");
  shown().action.onClick();
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  expect(client.bots.restore).toHaveBeenCalledWith({ botId: "a" });
});

it("still offers undo when the archived lists cannot be read", async () => {
  client.groups.listArchived.mockRejectedValueOnce(new Error("offline"));
  await archive({ bot: { id: "a", name: "여행" } });
  expect(shown().description).toBeUndefined();
});

it("reports a failed archive instead of claiming it worked", async () => {
  client.groups.archive.mockRejectedValueOnce(new Error("offline"));
  await archive({ group: { id: "g", name: "가족" } });
  expect(toast).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledOnce();
  expect(refresh).not.toHaveBeenCalled();
});

it("undoes only the group's own archive", async () => {
  await archive({ group: { id: "g", name: "가족" } });
  shown().action.onClick();
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
  expect(client.groups.restore).toHaveBeenCalledWith({ groupId: "g", groupOnly: true });
});

it("does not call a finished restore failed when only the list could not refresh", async () => {
  refresh.mockRejectedValue(new Error("offline"));
  await archive({ bot: { id: "a", name: "여행" } });
  expect(toast.error).not.toHaveBeenCalled();
  shown().action.onClick();
  await vi.waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
  expect(toast.error).toHaveBeenCalledWith("Chat restored, but the list could not refresh.");
  refresh.mockResolvedValue(undefined);
});
