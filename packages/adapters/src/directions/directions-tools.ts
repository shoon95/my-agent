import { containsSecret, directionsBlock } from "@rakazo/core";
import { publishMessage } from "../runs/assembly/run-messages.js";
import type { ToolHandlers } from "../runs/tools/run-tool-gate.js";
import {
  DIRECTIONS_ARGS_ERROR,
  directionsArgs,
  SHOW_DIRECTIONS,
} from "./directions.tool-definition.js";

export const directionsToolHandlers: ToolHandlers = {
  async [SHOW_DIRECTIONS]({ deps, run, secrets }, call) {
    const { data } = directionsArgs.safeParse(call.args);
    if (!data || containsSecret(data, secrets))
      return call.finish({ error: DIRECTIONS_ARGS_ERROR });
    const message = await publishMessage(deps, run, "bot", [directionsBlock(data)]);
    return call.finish({ shown: message !== null });
  },
};
