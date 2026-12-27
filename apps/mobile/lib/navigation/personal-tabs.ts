import type { useRouter } from "expo-router";

export type PersonalTab = "chats" | "today" | "meetings" | "connections";

/** 아래 탭을 눌러 화면을 바꾼다. 회의에서 돌아올 때는 밑에 있던 '오늘'로 되돌아간다. 새로 열면 오갈 때마다
 * 화면이 하나씩 쌓인다. */
export function openPersonalTab(
  router: Pick<ReturnType<typeof useRouter>, "dismissTo" | "push" | "setParams">,
  current: PersonalTab,
  next: PersonalTab,
): void {
  const today = { pathname: "/today", params: { section: next } } as const;
  if (next === current) return;
  if (next === "chats") router.dismissTo("/");
  else if (next === "meetings") router.push("/moa");
  else if (current === "chats") router.push(today);
  else if (current === "meetings") router.dismissTo(today);
  else router.setParams(today.params);
}
