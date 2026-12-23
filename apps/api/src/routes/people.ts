import {
  acceptPersonInvite,
  confirmPersonLink,
  confirmPersonMatch,
  createPersonInvite,
  endPersonLink,
  endPersonMatch,
  listPeople,
  listPersonMatches,
  offerPersonMatch,
  personMatchTimes,
  previewPersonInvite,
  requestPersonMatch,
  unblockPerson,
  updatePersonLink,
} from "@rakazo/db";
import type { RouterContext } from "./context.js";

/** 다른 계정과의 연결. 모두 로그인한 앱에서 본인이 누르는 것이고, 봇 도구로는 만들지 않는다. */
export function peopleRoutes(ctx: RouterContext) {
  const { authed } = ctx;
  const { prisma, events } = ctx.deps;
  const calendarForEveryone = ctx.deps.env?.deploymentLabs?.includes("calendar") ?? false;
  const ok = { ok: true as const };
  return {
    people: {
      list: authed.people.list.handler(({ context }) => listPeople(prisma, context.actor.userId)),
      invite: authed.people.invite.handler(async ({ context }) => {
        const { code, expiresAt } = await createPersonInvite(prisma, context.actor.userId);
        return { code, expiresAt: expiresAt.toISOString() };
      }),
      previewInvite: authed.people.previewInvite.handler(({ context, input }) =>
        previewPersonInvite(prisma, context.actor.userId, input.code),
      ),
      accept: authed.people.accept.handler(async ({ context, input }) => {
        const already = await acceptPersonInvite(prisma, context.actor, input.code, input);
        return { ...ok, already };
      }),
      confirm: authed.people.confirm.handler(async ({ context, input }) => {
        await confirmPersonLink(prisma, context.actor, input.id, input);
        return ok;
      }),
      update: authed.people.update.handler(async ({ context, input }) => {
        await updatePersonLink(prisma, context.actor, input.id, input);
        return ok;
      }),
      end: authed.people.end.handler(async ({ context, input }) => {
        await endPersonLink(prisma, context.actor.userId, input.id, input.block);
        return ok;
      }),
      unblock: authed.people.unblock.handler(async ({ context, input }) => {
        await unblockPerson(prisma, context.actor.userId, input.id);
        return ok;
      }),
      matches: authed.people.matches.handler(({ context }) =>
        listPersonMatches(prisma, context.actor.userId),
      ),
      requestMatch: authed.people.requestMatch.handler(async ({ context, input }) => {
        await requestPersonMatch(prisma, context.actor.userId, input, calendarForEveryone);
        return ok;
      }),
      matchTimes: authed.people.matchTimes.handler(({ context, input }) =>
        personMatchTimes(prisma, context.actor.userId, input, calendarForEveryone),
      ),
      offerMatch: authed.people.offerMatch.handler(async ({ context, input }) => {
        await offerPersonMatch(prisma, context.actor.userId, input.id, input.times);
        return ok;
      }),
      confirmMatch: authed.people.confirmMatch.handler(async ({ context, input }) => {
        await confirmPersonMatch(prisma, context.actor.userId, input, calendarForEveryone, events);
        return ok;
      }),
      endMatch: authed.people.endMatch.handler(async ({ context, input }) => {
        await endPersonMatch(prisma, context.actor.userId, input.id);
        return ok;
      }),
    },
  };
}
