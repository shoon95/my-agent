import { oc } from "@orpc/contract";
import * as z from "zod";
import { TimeZoneSchema } from "../account/preferences.js";
import { Id, IsoDate } from "../ids.js";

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

/**
 * 두 달력이 모두 비는 시간을 찾자는 요청. 보낸 사람에게는 상대가 고른 시각만 싣는다. 상대가 아직 안
 * 봤는지, 거절했는지, 함께 비는 시간이 없는지, 계정이 꺼졌는지는 모두 만료될 때까지 같은 `waiting`이다.
 */
const PersonMatchSchema = z.object({
  id: Id,
  connectionId: Id,
  /** 내가 보낸 것이면 true. */
  mine: z.boolean(),
  /** 보낸 사람 쪽 시간대의 첫날. */
  fromDay: z.iso.date(),
  days: z.int(),
  minutes: z.int(),
  /** `booked`면 약속이 끝나는 때다. 그때까지 두 사람의 목록에 남는다. */
  expiresAt: IsoDate,
  /** `booked`는 두 달력에 넣었다는 뜻이다. 그 뒤 각자 지우거나 옮긴 것은 알리지 않는다. */
  state: z.enum(["waiting", "offered", "booked", "closed"]),
  /** `offered`면 받은 사람이 고른 시각, `booked`면 잡은 시각 하나다. 나머지는 비어 있다. */
  times: z.array(IsoDate),
});
export type PersonMatch = z.infer<typeof PersonMatchSchema>;

export const MatchRequest = z.object({
  /** 연결의 번호. */
  id: Id,
  fromDay: z.iso.date(),
  days: z.int().min(1).max(14),
  minutes: z.literal([30, 60, 90, 120]),
});
export type MatchRequest = z.infer<typeof MatchRequest>;

/**
 * 맞추기를 거절하는 오류의 `code`. 누른 사람 자신의 사정만 알린다. `MATCH_TIME_GONE`은 누구의 사정인지
 * 가르지 않는다. 어느 한쪽과 겹치거나, 상대가 다시 골랐거나, 상대의 달력을 쓸 수 없을 때 모두 이것이다.
 */
export type MatchRefusal =
  | "MATCH_CALENDAR_OFF"
  | "MATCH_SHARED_SPACE"
  | "MATCH_TOO_MANY_ENTRIES"
  | "MATCH_ALREADY_SENT"
  | "MATCH_ALREADY_RECEIVED"
  | "MATCH_DAILY_LIMIT"
  | "MATCH_TIME_GONE";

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
    matches: oc.output(z.array(PersonMatchSchema)),
    requestMatch: oc.input(MatchRequest).output(Ok),
    /**
     * 받은 사람에게만 후보를 준다. 한 번에 3개까지, 두 번 뽑는다. 이미 뽑은 회차를 부르면 다시 뽑지 않고
     * 그때의 후보를 준다. `times`는 지금까지 뽑은 것 가운데 아직 지나지 않은 것이다.
     */
    matchTimes: oc
      .input(z.object({ id: Id, round: z.literal([1, 2]) }))
      .output(z.object({ round: z.int(), times: z.array(IsoDate) })),
    offerMatch: oc.input(z.object({ id: Id, times: z.array(IsoDate).min(1).max(6) })).output(Ok),
    /**
     * 보낸 사람이 고른 시각 하나를 누르면 두 사람의 이 앱 달력에 한 건씩, 둘 다 되거나 둘 다 안 된다.
     * 제목은 각자 상대에게 붙인 이름이다. 이미 잡은 시각을 다시 누르면 더 만들지 않고 성공으로 답한다.
     */
    confirmMatch: oc.input(z.object({ id: Id, time: IsoDate })).output(Ok),
    /**
     * 보낸 사람이면 취소, 받은 사람이면 거절이다. 거절한 것은 보낸 사람에게 알리지 않는다. 잡은 뒤에는 없는
     * 요청과 같다.
     */
    endMatch: oc.input(z.object({ id: Id })).output(Ok),
  },
};
