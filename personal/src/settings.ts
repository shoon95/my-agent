import type { Store } from "./store";

export function storeSetting(db: Store, key: string, value: string) {
  db.write(
    "INSERT INTO settings VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
    key,
    value,
  );
}
export function setting(db: Store, key: string) {
  return db.one("SELECT v FROM settings WHERE k=?", key)?.v ?? "";
}
export function wake(db: Store, now = Date.now()) {
  // As in the personal assistant's WakeQueue, count from the first event.
  if (!setting(db, "wake") && setting(db, "proactive") !== "off")
    storeSetting(db, "wake", String(now + 2000));
}
