import { oc } from "@orpc/contract";
import * as z from "zod";
import { TimeZoneSchema } from "../account/preferences.js";
import { Id } from "../ids.js";

/** 상대에게 비어 있음을 보여도 되는 요일과 시간. 일요일이 0이고, 분은 그날 0시부터 센다. */
const PersonHoursSchema = z
  .object({
    days: z.array(z.int().min(0).max(6)).min(1).max(7),
    startMinute: z.int().min(0).max(1439),
    endMinute: z.int().min(1).max(1440),
    timeZone: TimeZoneSchema,
  })
  .refine(
    ({ startMinute, endMinute }) => startMinute < endMinute,
    "The end must follow the start.",
  );

/** 한 연결에서 내 쪽만 정하고 나만 보는 것. */
const PersonSettingsSchema = z.object({
  /** 내가 상대에게 붙인 이름. 저장할 때 한 줄로 다듬고 1~40자인지 본다. 읽을 때는 막지 않는다. */
  label: z.string(),
  hours: PersonHoursSchema,
});
export type PersonSettings = z.infer<typeof PersonSettingsSchema>;

/** 이어졌거나 이어지는 중인 연결의 상태. */
const LinkState = z.enum(["needs_confirm", "waiting", "connected"]);

/** 상대에 대해 싣는 것은 계정 이름뿐이다. 메일 주소와 사용자 번호는 넣지 않는다. */
const PersonConnectionSchema = z.object({
  id: Id,
  state: z.enum([...LinkState.options, "blocked"]),
  /** 계정 이름. 보여 줄 이름이 없으면 비어 있고, 차단한 뒤에는 차단할 때 알던 이름이다. */
  name: z.string(),
  settings: PersonSettingsSchema.extend({
    /** 고른 공간을 지금 혼자 쓰지 않으면 false. 그동안 그 달력은 연결에 쓰이지 않는다. */
    calendarReady: z.boolean(),
  }).nullable(),
});
export type PersonConnection = z.infer<typeof PersonConnectionSchema>;

const Code = z.object({ code: z.string().trim().min(1).max(200) });
const Connection = z.object({ id: Id });
const Ok = z.object({ ok: z.literal(true) });

/** 같은 서버의 두 계정을 잇는다. 달력은 설정을 저장할 때 있던 공간의 것이다. */
export const peopleRpc = {
  people: {
    list: oc.output(z.array(PersonConnectionSchema)),
    invite: oc.output(z.object({ code: z.string(), expiresAt: z.string() })),
    previewInvite: oc.input(Code).output(z.object({ name: z.string() })),
    /**
     * 초대한 사람이 confirm을 눌러야 이어진다. 이미 목록에 있는 사람이면 초대도 설정도 쓰지 않고,
     * `already`에 그 연결의 상태를 싣는다.
     */
    accept: oc
      .input(PersonSettingsSchema.extend(Code.shape))
      .output(Ok.extend({ already: LinkState.nullable() })),
    confirm: oc.input(PersonSettingsSchema.extend(Connection.shape)).output(Ok),
    update: oc.input(PersonSettingsSchema.extend(Connection.shape)).output(Ok),
    /** 내 열린 초대도 모두 취소된다. 상대에게는 끊긴 것과 차단된 것이 같게 보인다. */
    end: oc.input(Connection.extend({ block: z.boolean() })).output(Ok),
    unblock: oc.input(Connection).output(Ok),
  },
};
