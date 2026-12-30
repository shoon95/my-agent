-- 새 계정과 새 봇의 기본 얼굴을 두부(rakazo)로 바꾼다.
ALTER TABLE "user" ALTER COLUMN "botAvatarSet" SET DEFAULT 'rakazo';
ALTER TABLE "bots" ALTER COLUMN "avatarSet" SET DEFAULT 'rakazo';

-- 예전 기본 얼굴을 쓰던 계정과 봇도 함께 옮긴다. 봇에 따로 고른 얼굴과 모양은 그대로 둔다.
UPDATE "user" SET "botAvatarSet" = 'rakazo' WHERE "botAvatarSet" = 'organic';
UPDATE "bots" SET "avatarSet" = 'rakazo' WHERE "avatarSet" = 'organic' AND NOT "avatarSetPinned" AND "color" NOT LIKE '%::shape_%';
