-- 넓히기만 한다. 새 키가 아직 보일 수 있는 화면의 주소를 봇마다 적는다. 비어 있으면 전처럼 화면을 본다.
ALTER TABLE "computers" ADD COLUMN "newKeyPages" JSONB;
