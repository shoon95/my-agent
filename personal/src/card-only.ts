import type { Store } from "./store";

/** 아침 브리핑의 카드에만 적고 모델에는 보내지 않는 항목. */
export const paymentTitle = "정기 결제 (메일로 짐작한 날짜예요)";
export const birthdayTitle = "생일 (폰 연락처에 적힌 날짜예요)";

/** 항목을 뺀 브리핑. 모델이 읽는 곳에는 카드에만 적는 것을 모두 뺀 이것을 쓴다. */
export function without(text: string, titles = [paymentTitle, birthdayTitle]) {
  return text
    .split("\n\n")
    .filter((part) => !titles.includes(part.split("\n")[0]))
    .join("\n\n");
}
/** 지난 카드에서도 그 항목을 지운다. 그것만 있던 카드는 없앤다. */
export function eraseFromCards(db: Store, title: string) {
  const cards = db.all(
    "SELECT id,text FROM briefings WHERE kind='morning' AND instr(text,?)",
    title,
  );
  for (const { id, text } of cards) {
    const left = without(text, [title]);
    if (left.includes("\n"))
      db.write("UPDATE briefings SET text=? WHERE id=?", left, id);
    else db.write("DELETE FROM briefings WHERE id=?", id);
  }
}
