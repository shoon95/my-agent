import { newClientId, textHash } from "@rakazo/core";
import { requireOptionalNativeModule } from "expo-modules-core";
import * as SecureStore from "expo-secure-store";
import { ActionError, requestPersonal } from "../meetings/personal-api";

/** 연락처에서 폰을 떠나는 것은 이것뿐이다. day는 "05-03"이다. */
type Birthday = { name: string; day: string };
type Phone = {
  allowed(data: "contacts", ask: boolean): Promise<boolean>;
  birthdays(): Promise<Birthday[]>;
};
/** id는 켤 때마다 폰이 새로 정한다. 꺼져 있으면 null이고, 옛 서버에는 없다. */
export type BirthdayDay = { today: string; birthdays?: { id: string; count: number } | null };
/** 이 폰에서 켠 뒤 마지막으로 연락처를 본 날과, 서버에 있는 목록의 해시. 답을 받지 못해 모르면 null이다. */
type Kept = { day: string; list: number | null };

/** 생일을 읽을 수 있는 폰. iPhone과 웹, 이 기능이 없는 앱 빌드에서는 null이다. */
export function birthdayPhone() {
  const phone = requireOptionalNativeModule<Partial<Phone>>("RakazoPhoneData");
  return phone?.birthdays ? (phone as Phone) : null;
}

const key = (id: string) => `rakazo.birthdays.${id}`;
const keep = (id: string, kept: Kept) => SecureStore.setItem(key(id), JSON.stringify(kept));
const recall = (id: string): Kept | null => JSON.parse(SecureStore.getItem(key(id)) ?? "null");
const hash = (people: Birthday[]) => textHash(JSON.stringify(people));

/** 켜면 권한을 묻고 연락처의 생일을 보낸다. 끄면 서버가 저장한 생일을 지운다. */
export async function switchBirthdays(generation: number, on: boolean): Promise<BirthdayDay> {
  const send = (change: object) =>
    requestPersonal<BirthdayDay>(generation, "today", { action: "birthdays", ...change });
  if (!on) return send({ people: null });
  const phone = birthdayPhone();
  if (!(await phone?.allowed("contacts", true)))
    throw new ActionError(
      "연락처 권한이 꺼져 있어요. 폰의 설정 → 앱 → 이 앱 → 권한 → 연락처에서 허용한 뒤 다시 켜 주세요.",
    );
  const people = await phone!.birthdays();
  // 번호를 먼저 적어 두면, 답을 받지 못했는데 서버가 켰어도 이 폰이 이어서 보낸다.
  const id = newClientId();
  keep(id, { day: "", list: null });
  const day = await send({ people, id, on });
  keep(id, { day: day.today, list: hash(people) });
  return day;
}

/**
 * 이 폰에서 켠 것이면 하루에 한 번 연락처를 다시 보고, 달라졌을 때만 보낸다. 권한은 묻지 않는다.
 * id와 today는 화면에 남아 있던 옛 답일 수 있어, 연락처를 읽기 전에 서버에 다시 묻는다.
 */
export async function refreshBirthdays(generation: number, id: string, today: string) {
  const phone = birthdayPhone();
  const before = phone && recall(id);
  if (!before || before.day === today) return;
  const now = await requestPersonal<BirthdayDay>(generation, "today");
  // 답을 기다리는 사이 다른 화면이 먼저 봤을 수 있다.
  const { day, list } = recall(id) ?? before;
  if (now.birthdays?.id !== id || day === now.today) return;
  // 읽지 못해도 오늘은 다시 보지 않는다.
  keep(id, { day: now.today, list });
  if (!(await phone.allowed("contacts", false))) return;
  const people = await phone.birthdays();
  if (hash(people) === list) return;
  // 답을 받지 못하면 서버에 어느 목록이 있는지 모른다. 그때는 다음에 같은 목록이라도 보낸다.
  keep(id, { day: now.today, list: null });
  await requestPersonal(generation, "today", { action: "birthdays", people, id });
  keep(id, { day: now.today, list: hash(people) });
}
