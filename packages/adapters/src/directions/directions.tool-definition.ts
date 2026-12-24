import type { ConnectorTool } from "@rakazo/adapter-kit";
import { Directions } from "@rakazo/contracts";
import { findSensitiveText, flatProductText } from "@rakazo/core";
import { z } from "zod";

export const SHOW_DIRECTIONS = "show_directions";

/**
 * 단추에 보이는 이름이 곧 지도에 넘기는 이름이다. 주소처럼 생긴 값은 받지 않는다. 카드 번호나 비밀번호는
 * 장소일 수 없어 묻지 않고 거절한다. 안 보이는 글자가 이름 가운데 있으면 그 검사를 피할 수 있어 받지
 * 않는다. 앞뒤에 붙은 것과 그림 글자의 모양 표시는 뜻이 없어 뺀다.
 */
const place = z
  .string()
  .max(100)
  .transform((value) =>
    value.replace(/^[\s\p{Cf}]+|[\s\p{Cf}]+$|(?<=\p{ExtPict})[\uFE0E\uFE0F]/gu, ""),
  )
  .refine((name) => !/[\p{Cf}\p{Default_Ignorable_Code_Point}]/u.test(name))
  .transform((name) => flatProductText(name) ?? "")
  .refine((name) => /[\p{L}\p{N}]/u.test(name) && !/:\/\/|^www\./i.test(name))
  .refine((name) => !/(?:\d[\s-]*){13}/.test(name) && !findSensitiveText(name).length);

export const directionsArgs = Directions.extend({
  destination: place.describe(
    "The place's name as a map search finds it, in the local language when you know it, such as 강남역. Add its district or street address when the name alone could mean several places",
  ),
  from: place
    .optional()
    .describe("Where to start, only when the user named a place. Leave it out for where they are"),
  by: Directions.shape.by.describe("Use transit when the user did not say"),
});

export const DIRECTIONS_ARGS_ERROR =
  "Pass destination, and from if the user named one, as a place name or street address of at most 100 characters, never a web address, a secret or invisible characters, and by as transit, driving or walking.";

export const directionsTools: ConnectorTool[] = [
  {
    name: SHOW_DIRECTIONS,
    description:
      "Show a button that opens directions to a place in the user's map app, or a web map when they have none. Use it instead of web_search when they ask how to get somewhere. The map starts from where they are by itself, so do not call get_current_location for this. You do not see the route: never guess the travel time, the distance or which line to take, and say the map shows them. Do not write map links yourself.",
    inputSchema: z.toJSONSchema(directionsArgs, { io: "input" }),
  },
];
