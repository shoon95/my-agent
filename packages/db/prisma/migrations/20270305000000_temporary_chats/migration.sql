-- 임시 대화는 표시가 있는 곁가지 대화다. 두 칸이 모두 비어 있으면 전과 같은 대화다.
ALTER TABLE "threads"
  ADD COLUMN "temporaryUntil" TIMESTAMP(3),
  ADD COLUMN "temporaryClosedAt" TIMESTAMP(3),
  ADD CONSTRAINT "threads_temporary_chk" CHECK (
    "temporaryUntil" IS NULL OR "sideChatOfMessageId" IS NOT NULL
  ) NOT VALID;
CREATE INDEX "threads_temporaryUntil_idx" ON "threads" ("temporaryUntil")
  WHERE "temporaryUntil" IS NOT NULL;
