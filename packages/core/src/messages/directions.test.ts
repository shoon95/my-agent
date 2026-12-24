import { expect, it } from "vitest";
import { blocksToAgentHistoryText } from "./attachments.js";
import {
  directionsBlock,
  mapAppUrls,
  placeTarget,
  webDirectionsUrl,
  webMapUrl,
} from "./directions.js";
import { visibleTextFromMarkdown } from "./message-quote.js";
import { copyableMessageText } from "./message-text.js";

const gangnam = { destination: "강남역", by: "transit" } as const;
const GANGNAM = "%EA%B0%95%EB%82%A8%EC%97%AD";
const WEB = `https://www.google.com/maps/dir/?api=1&destination=${GANGNAM}&travelmode=transit`;
/** 주소의 칸과 마크다운 링크를 깨려는 이름. */
const TRICKY = "A&B`[x](y) <i>\\ &travelmode=x#1?'*+%20!";

it("이름과 가는 방법만으로 웹 지도의 길찾기 주소를 만든다", () => {
  expect(webDirectionsUrl(gangnam)).toBe(WEB);
  const href = webDirectionsUrl({ destination: TRICKY, from: `${TRICKY}2`, by: "driving" });
  expect(href).not.toMatch(/[()'"<>\s]/);
  expect(Object.fromEntries(new URL(href).searchParams)).toEqual({
    api: "1",
    origin: `${TRICKY}2`,
    destination: TRICKY,
    travelmode: "driving",
  });
});

it("지도 앱에는 목적지 이름만 네이버 지도, 카카오맵 차례로 준다", () => {
  expect(mapAppUrls(gangnam, "app.id")).toEqual([
    `nmap://search?query=${GANGNAM}&appname=app.id`,
    `kakaomap://search?q=${GANGNAM}`,
  ]);
  // 두 앱의 이름 주소는 출발지를 받지 못한다.
  expect(mapAppUrls({ ...gangnam, from: "서울역" }, "app.id")).toEqual([]);
});

it("단추를 모르는 앱과 대화 앱에는 같은 곳을 여는 링크로 보인다", () => {
  expect(directionsBlock(gangnam)).toEqual({
    kind: "text",
    text: `[강남역](${WEB})`,
    directions: gangnam,
  });
  const { text } = directionsBlock({ destination: TRICKY, from: "[서울역]", by: "walking" });
  expect(visibleTextFromMarkdown(text)).toBe(`[서울역] – ${TRICKY}`);
});

it("복사하면 이름과 주소가 나오고, 봇의 다음 차례에는 주소 없이 남는다", () => {
  const blocks = [directionsBlock({ ...gangnam, from: "서울역" })];
  expect(copyableMessageText({ blocks })).toMatch(/^강남역 https:\/\/www\.google\.com\/\S+$/);
  const history = blocksToAgentHistoryText(blocks);
  expect(history).toBe(
    '[directions button: {"destination":"강남역","by":"transit","from":"서울역"}]',
  );
});

it("장소는 웹 지도에서 이름만 찾고, 화상 회의 주소면 그 주소를 연다. 뒤에 붙은 말은 넘기지 않는다", () => {
  const href = webMapUrl(TRICKY);
  expect(href.split("?")[0]).toBe("https://www.google.com/maps/search/");
  expect(href).not.toMatch(/[()'"<>\s]/);
  expect(Object.fromEntries(new URL(href).searchParams)).toEqual({ api: "1", query: TRICKY });
  expect(placeTarget("HTTPS://meet.example.test/a-b (암호 1234)")).toEqual({
    link: "HTTPS://meet.example.test/a-b",
  });
  for (const place of ["강남역 2번 출구", "httpstown", "javascript:alert(1)"])
    expect(placeTarget(place)).toEqual({ map: place });
  expect(placeTarget("본관 3층 https://meet.example.test/a 암호 1234")).toEqual({
    map: "본관 3층",
  });
  for (const address of ["https://meet.example.test:abc", "https:/meet.example.test/a", "https:"])
    expect(placeTarget(`${address} 암호 1234`)).toBeNull();
});
