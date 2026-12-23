-- 추가만 한다. 이전 서버는 이 표들을 읽지 않는다.
CREATE TABLE "person_invites" (
    "tokenHash" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "person_invites_pkey" PRIMARY KEY ("tokenHash")
);

CREATE TABLE "person_links" (
    "id" TEXT NOT NULL,
    "userAId" TEXT NOT NULL,
    "userBId" TEXT NOT NULL,
    "inviterId" TEXT NOT NULL,
    "status" TEXT NOT NULL,

    CONSTRAINT "person_links_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "person_links_two_people_chk" CHECK ("userAId" <> "userBId" AND "inviterId" IN ("userAId", "userBId")),
    CONSTRAINT "person_links_status_chk" CHECK ("status" IN ('pending', 'active'))
);

-- "spaceId"에는 외래 키를 두지 않는다. 공간을 지우거나 다른 서버로 옮겨도 막히지 않고,
-- 읽을 때마다 혼자 쓰는 공간인지 다시 확인한다.
CREATE TABLE "person_link_sides" (
    "linkId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "days" INTEGER[],
    "startMinute" INTEGER NOT NULL,
    "endMinute" INTEGER NOT NULL,
    "timeZone" TEXT NOT NULL,

    CONSTRAINT "person_link_sides_pkey" PRIMARY KEY ("linkId", "userId")
);

CREATE TABLE "person_blocks" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "blockedUserId" TEXT NOT NULL,
    "label" TEXT NOT NULL,

    CONSTRAINT "person_blocks_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "person_invites_createdByUserId_idx" ON "person_invites"("createdByUserId");
CREATE UNIQUE INDEX "person_links_userAId_userBId_key" ON "person_links"("userAId", "userBId");
CREATE INDEX "person_links_userBId_idx" ON "person_links"("userBId");
CREATE UNIQUE INDEX "person_blocks_userId_blockedUserId_key" ON "person_blocks"("userId", "blockedUserId");
CREATE INDEX "person_blocks_blockedUserId_idx" ON "person_blocks"("blockedUserId");

ALTER TABLE "person_invites" ADD CONSTRAINT "person_invites_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "person_links" ADD CONSTRAINT "person_links_userAId_fkey" FOREIGN KEY ("userAId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "person_links" ADD CONSTRAINT "person_links_userBId_fkey" FOREIGN KEY ("userBId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "person_link_sides" ADD CONSTRAINT "person_link_sides_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "person_links"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "person_blocks" ADD CONSTRAINT "person_blocks_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "person_blocks" ADD CONSTRAINT "person_blocks_blockedUserId_fkey" FOREIGN KEY ("blockedUserId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 사용자 요청은 자기 것을 읽기만 한다. 바꾸는 일은 모두 people/person-links.ts의 시스템 범위에서 한다.
-- 초대는 읽을 일도 없어 사용자용 정책을 두지 않는다.
ALTER TABLE "person_invites" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "person_invites_system" ON "person_invites"
  USING ((SELECT app_rls_bypass()));

ALTER TABLE "person_links" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "person_links_tenant" ON "person_links" FOR SELECT
  USING (NULLIF(current_setting('app.user_id', true), '') IN ("userAId", "userBId"));
CREATE POLICY "person_links_system" ON "person_links"
  USING ((SELECT app_rls_bypass()));

ALTER TABLE "person_link_sides" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "person_link_sides_tenant" ON "person_link_sides" FOR SELECT
  USING ("userId" = NULLIF(current_setting('app.user_id', true), ''));
CREATE POLICY "person_link_sides_system" ON "person_link_sides"
  USING ((SELECT app_rls_bypass()));

ALTER TABLE "person_blocks" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "person_blocks_tenant" ON "person_blocks" FOR SELECT
  USING ("userId" = NULLIF(current_setting('app.user_id', true), ''));
CREATE POLICY "person_blocks_system" ON "person_blocks"
  USING ((SELECT app_rls_bypass()));

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rakazo_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "person_invites", "person_links", "person_link_sides", "person_blocks" TO rakazo_app;
  END IF;
END $$;
