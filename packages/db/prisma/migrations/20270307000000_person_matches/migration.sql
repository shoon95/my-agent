-- 추가만 한다. 이전 서버는 이 표를 읽지 않는다.
CREATE TABLE "person_matches" (
    "id" TEXT NOT NULL,
    "linkId" TEXT,
    "requesterId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "fromDay" TEXT NOT NULL,
    "days" INTEGER NOT NULL,
    "minutes" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'sent',
    "round" INTEGER NOT NULL DEFAULT 0,
    "slots" TIMESTAMP(3)[],
    "offered" TIMESTAMP(3)[],
    "sentAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "person_matches_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "person_matches_status_chk" CHECK ("status" IN ('sent', 'offered', 'declined', 'withdrawn', 'cancelled')),
    CONSTRAINT "person_matches_round_chk" CHECK ("round" BETWEEN 0 AND 2)
);

CREATE INDEX "person_matches_linkId_idx" ON "person_matches"("linkId");
CREATE INDEX "person_matches_requesterId_sentAt_idx" ON "person_matches"("requesterId", "sentAt");
CREATE INDEX "person_matches_recipientId_idx" ON "person_matches"("recipientId");

-- 끊으면 번호만 비운다. 요청은 이 번호로만 찾으므로 함께 끝나고, 행은 하루 상한을 세려고 남는다.
ALTER TABLE "person_matches" ADD CONSTRAINT "person_matches_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "person_links"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "person_matches" ADD CONSTRAINT "person_matches_requesterId_fkey" FOREIGN KEY ("requesterId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "person_matches" ADD CONSTRAINT "person_matches_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 받은 사람만 읽는다. 보낸 사람이 읽을 수 있으면 아직 고르지 않은 후보와 거절이 드러난다.
ALTER TABLE "person_matches" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "person_matches_tenant" ON "person_matches" FOR SELECT
  USING ("recipientId" = NULLIF(current_setting('app.user_id', true), ''));
CREATE POLICY "person_matches_system" ON "person_matches"
  USING ((SELECT app_rls_bypass()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "person_matches" TO rakazo_app;
  END IF;
END $$;
