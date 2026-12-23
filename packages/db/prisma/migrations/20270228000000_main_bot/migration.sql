ALTER TABLE "user" ADD COLUMN "mainBotId" TEXT;
ALTER TABLE "user" ADD CONSTRAINT "user_mainBotId_fkey"
  FOREIGN KEY ("mainBotId") REFERENCES "bots"("id") ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
CREATE INDEX "user_mainBotId_idx" ON "user" ("mainBotId");
