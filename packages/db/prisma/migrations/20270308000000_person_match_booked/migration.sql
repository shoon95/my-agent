-- 넓히기만 한다. 이전 서버는 'booked'를 쓰지 않아 새 규칙에 걸리지 않는다.
-- NOT VALID라 표를 잠근 채 있는 행을 훑지 않는다. 있는 행은 좁은 옛 규칙을 이미 지켰다.
ALTER TABLE "person_matches" DROP CONSTRAINT "person_matches_status_chk";
ALTER TABLE "person_matches" ADD CONSTRAINT "person_matches_status_chk"
  CHECK ("status" IN ('sent', 'offered', 'declined', 'withdrawn', 'cancelled', 'booked')) NOT VALID;
