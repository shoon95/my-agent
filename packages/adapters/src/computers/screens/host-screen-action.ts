import { z } from "zod";

// 승인 카드도 이 규칙으로 단계를 읽는다. 웹의 시험용 화면이 승인 카드 코드를 브라우저에서 부르므로
// `node:` 모듈을 쓰지 않는다.
const element = z.number().int().min(0).max(100_000);
const coordinate = z.number().finite().min(0).max(20_000);

export const hostScreenAction = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("click"),
    element: element.optional(),
    x: coordinate.optional(),
    y: coordinate.optional(),
    button: z.enum(["left", "right"]).optional(),
    double: z.boolean().optional(),
  }),
  z.object({ kind: z.literal("type"), text: z.string().max(10_000), element: element.optional() }),
  z.object({ kind: z.literal("set"), element, value: z.string().max(10_000) }),
  z.object({
    kind: z.literal("key"),
    key: z.string().min(1).max(32),
    modifiers: z
      .array(z.enum(["cmd", "shift", "option", "ctrl"]))
      .max(4)
      .optional(),
    element: element.optional(),
  }),
  z.object({
    kind: z.literal("scroll"),
    direction: z.enum(["up", "down", "left", "right"]),
    amount: z.number().int().min(1).max(20).optional(),
    element: element.optional(),
    x: coordinate.optional(),
    y: coordinate.optional(),
  }),
  z.object({
    kind: z.literal("menu"),
    path: z.array(z.string().min(1).max(200)).min(1).max(8),
  }),
  z.object({ kind: z.literal("wait"), ms: z.number().int().min(0).max(5_000) }),
]);
