import { ORPCError } from "@orpc/server";
import { SPENDING_MINOR_DIGITS } from "@rakazo/contracts";
import { recentPayments, saveSpendingLimit, spendingStatus } from "@rakazo/db";
import type { RouterContext } from "./context.js";

/** The account's spending limit. Only the user sets it; bots have no tool for it. */
export function spendingLimitRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  return {
    spendingLimit: {
      get: authed.spendingLimit.get.handler(({ context }) =>
        spendingStatus(deps.prisma, context.actor.userId),
      ),
      set: authed.spendingLimit.set.handler(async ({ context, input }) => {
        const { limit, minorDigits = 2 } = input;
        // Said here, not in the schema, so that the old app shows the user why.
        if (limit && minorDigits !== SPENDING_MINOR_DIGITS[limit.currency])
          throw new ORPCError("BAD_REQUEST", {
            message: "Update the app to set a limit in this currency.",
          });
        await saveSpendingLimit(deps.prisma, context.actor.userId, limit);
        return spendingStatus(deps.prisma, context.actor.userId);
      }),
      payments: authed.spendingLimit.payments.handler(({ context }) =>
        recentPayments(deps.prisma, context.actor.userId),
      ),
    },
  };
}
