import { expectLinearTime } from "@rakazo/contracts/test-timing";
import { describe, expect, it, vi } from "vitest";
import { DAY_MS, wallTime } from "../primitives/time.js";
import { findMessageDetails } from "./message-details.js";

const SEOUL = "Asia/Seoul";
// Tuesday 22 December 2026, 14:00 in Seoul.
const SENT = "2026-12-22T14:00";
const find = (text: string, sent = SENT, timeZone: string | undefined = SEOUL) => {
  const sentAt = Date.parse(`${sent}:00+09:00`);
  return findMessageDetails(text, { sentAt, now: sentAt + 60_000, timeZone });
};

// One message per " // " or line. 「」 marks what must be recognized: with no mark, nothing may be.
// "↵" is a line break inside a message.
const messages = (table: string) =>
  table
    .trim()
    .split(/ \/\/ |\n/)
    .map((message) => message.replaceAll("↵", "\n"));

const PHONES = `
치과 전화는 「02-2345-6789」예요. // 담당자 휴대폰: 「010-1234-5678」 // 문자는 「01012345678」로 보내면 돼요. // 연락처 「010.1234.5678」 (김 과장님) // 예전 전화 「011-234-5678」도 아직 써요.
매장 「(031) 234-5678」, 평일만 받아요. // 부산점 「051)123-4567」 // 고객센터는 「1588-1234」이고 24시간이에요. // 상담은 「1577-2580」으로 하세요. // 문의는 「1577-1000」이에요. // 무료 상담 「080-123-4567」
기사님 안심번호 「0502-1234-5678」 // 인터넷 전화 「070-1234-5678」로 와요. // 해외에서는 「+82 10-1234-5678」로 거세요. // Call 「+82-2-2345-6789」 from abroad. // 불이 나면 「119」에 바로 신고하세요.
피싱이면 「112」로 신고하세요. // | 고객센터 | 「1588-1234」 | // - 병원: **「031-234-5678」** // 전화 「02-123-4567」, 팩스 02-123-4568 // 「010-1234-5678」, 「02-345-6789」 둘 다 돼요.
계좌는 110-123-456789, 문의: 「02-123-4567」 // | 지점 | 전화 | 팩스 |↵| --- | --- | --- |↵| 본사 | 「02-1234-5678」 | 02-1234-5679 | // 전화 「02-1234-5678」(내선 3)
구분 | 본사↵--- | ---↵전화 | 「02-1234-5678」↵팩스 | 02-1234-5679 // T. 「02-1234-5678」 / F. 02-1234-5679 // 연락처↵- 「02-1234-5678」 (대표)↵- 02-1234-5679 (팩스)
방콕 호텔 전화는 「02-123-4567」이에요. // 전화는 「02-1234-5678」이에요. 팩스는 02-1234-5679예요.`;

const NOT_PHONES = `
가격은 1,588,000원이에요. // 총 1588-1599원 사이예요. // 주문번호 010-1234-5678 // 입금 계좌는 110-123-456789예요. // 기업은행 010-1234-5678로 보내 주세요. // 010-1234-5678로 입금해 주세요.
02-1234-5678 (예금주 홍길동) // 카드번호 1588 1234 5678 9012 // 인증번호 119에 답하지 마세요. // 회원번호 1588-1234 // 060-123-4567은 유료 전화예요. // 1800-1850년에 지은 집이에요. // 상담 1800-1900 가능해요.
119번 버스를 타세요. // 모델 010-1234-5678 제품이에요. // 버전 1.010-1234-5678 // 파일 a010-1234-5678.pdf를 열었어요. // https://example.com/010-1234-5678 // 02-123-45678은 틀린 번호예요.
IP는 192.168.010.1234예요. // 전화 02-1234-5678↵계좌 02-1234-5678 // 계좌번호↵010-1234-5678 // 입금 계좌↵홍길동↵010-1234-5678 // 치과 번호는 02-2345-6789예요. // 119에 신고된 건수예요.
사번 010-1234-5678 // | 은행 | 계좌번호 |↵| --- | --- |↵| 신한 | 010-1234-5679 | // 비밀번호: 02-1234-5678 // 회의 ID 010 1234 5678 // 객실에서 119번으로 연락 주세요.
계좌를 문의하셨죠? 010-1234-5678이에요. // 전화 1588-1234↵계좌 1588\\-1234\\-5678 // 문의 1588-1234**-5678** // 문의 1588-1234５６７８ // 문의 010-1234-5678\u20609 // 연락처: 02-1234-5679 (팩스)
팩스 연락처: 02-1234-5679 // 팩시밀리 02-1234-5679 // F: 02-1234-5679 // 문의 02-1234-5679, 팩스 전용이에요. // | 지점 | 구분 | 연락처 |↵| --- | --- | --- |↵| 본사 | 팩스 | 02-1234-5679 |
| 이름 | 연락처 |↵| --- | --- |↵| 팩스 | 02-1234-5679 | // 팩스 목록이에요.↵↵| 이름 | 연락처 |↵| --- | --- |↵| 본사 | 02-1234-5679 | // 팩스↵본사↵02-1234-5678
팩스 02-1234-5678, 02-1234-5679 // 2027년에 바뀐 팩스 연락처↵- 031-123-4567 // 문의 &#8238; 0505-4321-5050 // 문의 &rlm; 1688-1588 // \u202E전화 010-1234-5678 // 전화 שלום 1688-1588
> | 지점 | 팩스 |↵> | --- | --- |↵> | 본사 | 02-1234-5679 |`;

const PARCELS = `
운송장: CJ대한통운 「1234-5678-9012」 // 택배사: CJ대한통운↵운송장 번호: 「123456789012」 // 우체국택배 등기번호 「6234567890123」
등기 우체국 「62345-6789-0123」이에요. // 로젠택배 「123-4567-8901」 // 송장 「1234 5678 9012」 (CJ대한통운)
대한통운 송장번호는 「1234567890」이에요. // 로젠택배 기사님 전화 「010-1234-5678」`;

const NOT_PARCELS = `
CJ대한통운 1234-5678-9012로 보냈어요. // 주문 번호: 1234-5678-9012 (CJ대한통운) // 운송장 1234-5678-9012로 보냈어요. // 한진택배 1234-5678-9012 // CJ대한통운 말고 롯데택배 1234-5678-9012로 왔어요.
송장 1234-5678-9012 (CJ대한통운), 송장 2345-6789-0123 (롯데택배) // CJ대한통운 송장 12345678901은 자릿수가 달라요. // 우체국 계좌 1234567890123 // CJ대한통운 매출 1234567890원
주민등록번호:↵9001011234567 우체국 // 우체국에서 본인 확인 9001011234567 // 우체국 등기 9001011234567 // OTP 123456789012 CJ대한통운 // 우체국 보험 증권번호 1234567890123 // 택배 주문 1234-5678-9012 CJ대한통운
CJ대한통운 송장 12345678901↵로젠 송장 12345678901 // 송장 1234-5678-9012 (CJ대한통운 아님) // CJ대한통운 택배 1234-5678-9012 (쿠폰) // 배송: 1234567890 (CJ대한통운)
주문번호↵1. 책↵- 택배 1234-5678-9012 (CJ대한통운) // 1. 주문번호↵- 택배 1234-5678-9012 (CJ대한통운) // | 구분 | 주문번호 | 택배사 |↵| --- | --- | --- |↵| 택배 | 1234-5678-9012 | CJ대한통운 |`;

const DATES = `
치과는 「12월 24일 오후 3시」예요. // 「12월 24일(목) 오후 3시 30분」에 만나요. // 회의: 「2026-12-28 15:00」 // 「2027년 1월 5일 오전 10시 반」 출발 // 「2026.12.30 09:30」 도착 예정이에요.
「12/24(목) 19:00」 저녁 약속 // 면접은 「1월 3일 오후 2시~4시」예요. // 「월요일 12월 28일 오후 3시」 // 「12월 31일 14:00-15:30」 점검 // 예약 시간: 「12월 28일 오후 3시」 // 「12월 28일 오후 3시부터 5시」까지예요.
「12월 28일 14:00 ~ 15:30」으로 옮겼어요. // 「12월 28일 오후 3시」에 만나기로 했어요. // 「12월 28일 오후 3시」부터 2시간 // 「12월 28일 오후 3시 30분」이 비어 있어요. // 「12월 28일 오후 3시」 Zoom
「12월 28일 오후 3시」 분당 모임 // **「12월 28일 오후 3시」** 전화 상담 // 「1월 5일 오후 3시」로 예약했어요. // 「3월 22일 오후 3시」 // 「12월 28일 오후 3시」↵↵3명이 와요. // - 「12월 28일 오후 3시」↵- 「12월 29일 오후 4시」↵- 3층
1. 치과: 「12월 28일 오후 3시」↵2. 은행: 「12월 29일 오전 10시」 // * 「12월 28일 오후 3시」↵* 2명 // 세부 도착 시간은 「12월 28일 오전 9시」예요. // London 오피스 미팅은 「12월 28일 오후 3시」예요.
「1월 3일 오후 2시」에 찍은 사진이에요.`;

const NOT_DATES = `
12월 24일에 만나요. // 내일 오후 3시에 만나요. // 오늘은 12월 28일이에요. 내일 오후 3시에 만나요. // 다음 주 월요일 오후 3시 // 12월 1일 오후 3시에 다녀왔어요. // 25년 12월 24일 오후 3시 기록이에요.
2025년 일정이에요.↵- 회의↵- 12월 24일 오후 3시 // 3월 23일 오후 3시 // 12월 24일(금) 오후 3시 // 화요일 12월 28일 오후 3시 // 12월 32일 오후 3시 // 2월 30일 오전 10시 // 1/2 10:00 비율이에요.
2026-12-24 15:00:21 로그예요. // 12월 28일 3시 // 12월 28일 밤 12시 // 12월 28일 25:00 // 12월 28일 오후 3시간 동안 비워 두세요. // 음력으로 1월 1일 오전 10시 // 음력 2027년 1월 1일 오전 10시
12월 28일 오후 3시 반도체 세미나 // 12월 28일 오후 3시 반납 // 12월 28일 오후 3시 4분기 실적 회의 // 12월 28일 오후 3시 30 // 12월 28일 오후 3시 삼십분 // 12월 28일 오후 3시  30분 // 12월 28일 오후 3시\u00A030분
12월 28일 오후 3시 **30분**에 만나요. // 12월 28일 오후 3시↵30분에 만나요. // 12월 28일 오후 3시↵**30분**에 만나요. // 12월 28일 오후 3시  반 // 2026-12-28 03:00 PM // 2026-12-28 03:00  PM
12월 28일 03:00(오후) // 12월 28일 03:00 오후 // 12월 28일 08:00 **p.m.** // 2026-12-28 15:00Z // 2026-12-28 15:00 +00:00 // 2026-12-24 15:00  UTC // 12월 28일 오전 10시(미 동부)
12월 24일 오후 3시 (현지 시각) // 12월 28일 오후 3시 10분 전까지 와 주세요 // 12월 28일 오후 3시 20분 간격으로 출발 // 12월 28일 오후 3시 전까지 내세요 // 12월 28일 오후 3시 이후 // 12월 28일 오후 3시~29일 오후 5시
12월 28일 오후 3시 ~ 오후 5시  30분 // 12월 28일 17:45부터 22:45 UTC // 12월 24일 10:00~00:00 // 12월 28일 오전 11시~0시 30분
작년 12월 28일 오후 3시 // 내년 12월 28일 오후 3시 // > 12월 28일 오후 3시↵> 30분에 만나요. // 12월 28일 오후 3시 ３０분 // 12월 28일 오후 3시 \u206030분`;

const ADDRESSES = `
「서울 중구 세종대로 110」 3층이에요. // 「서울특별시 강남구 테헤란로 152」로 오세요. // 주소: 「경기 성남시 분당구 판교역로192번길 12」
「성남시 분당구 판교역로 166」(백현동) // 「강남구 봉은사로 524」예요. // 「부산 해운대구 우동 1408-5」 앞 // 「서울 구로구 디지털로26길 5」 // 「서울 강남구 테헤란로 8길 12」
「세종특별자치시 한누리대로 2130」 // 「제주특별자치도 제주시 첨단로 242」 // 「경기도 양평군 서종면 북한강로 684-11」`;

const NOT_ADDRESSES = `
서울 중구 세종대로에서 만나요. // 서울 강남구 가로수길 3곳을 추천해요. // 서울 강남구 강남대로 3번 출구 // 서울 중구 을지로 3가역
부산 해운대구 해운대로 3km 구간 // 서울 종로구 종로 30분 거리예요. // 서울 강남구 역삼동 3-4명이 살아요. // 우리 집으로 3명이 와요.
서울 강남구 맛집으로 3군데 골랐어요. // 강서구 회사로 12명이 가요. // 광주 가는 길 2시간 걸려요.
서울 강남구 테헤란로 12:00부터 통제 // 서울 노원구 버스로 5 // 서울 중구 세종대로 2026 새해맞이 // 서울 강남구 최대로 15`;

describe("findMessageDetails", () => {
  it.each(
    [PHONES, PARCELS, DATES, ADDRESSES, NOT_PHONES, NOT_PARCELS, NOT_DATES, NOT_ADDRESSES].flatMap(
      messages,
    ),
  )("%j", (message) => {
    const expected = [...message.matchAll(/「(.+?)」/g)].map(([, text]) => text);
    expect(find(message.replace(/[「」]/g, "")).map((detail) => detail.text)).toEqual(expected);
  });

  it.each([
    ["(031) 234-5678", "0312345678"],
    ["+82 10-1234-5678", "+821012345678"],
    ["+82-02-345-6789", "+8223456789"],
    ["+82 60-123-4567", undefined],
  ])("dials %j as %j", (text, number) => {
    expect(find(text)[0]).toEqual(number && { kind: "phone", text, number });
  });

  it.each([
    ["12월 24일(목) 오후 3시", "2026-12-24T15:00", 60],
    ["1월 3일 오후 2시~4시", "2027-01-03T14:00", 120],
    ["12월 28일 오전 11시부터 1시", "2026-12-28T11:00", 120],
    ["12월 27일 낮 12시", "2026-12-27T12:00", 60],
    ["12월 24일 정오", "2026-12-24T12:00", 60],
    ["12월 28일 저녁 7시 반", "2026-12-28T19:30", 60],
    ["2026/12/30 09:30", "2026-12-30T09:30", 60],
  ])("reads %j as %s in Seoul", (text, local, minutes) => {
    const startsAt = new Date(`${local}:00+09:00`);
    const endsAt = new Date(startsAt.getTime() + minutes * 60_000);
    expect(find(text)).toEqual([{ kind: "date", text, startsAt, endsAt, title: text }]);
  });

  it("reads times in the given time zone, and none without one or once they are past", () => {
    const text = "12월 23일 오전 9시, 02-123-4567";
    const [start] = find(text, SENT, "America/New_York");
    expect(start).toMatchObject({ startsAt: new Date("2026-12-23T14:00:00.000Z") });
    const sentAt = Date.parse(`${SENT}:00+09:00`);
    const read = (now: number, timeZone?: string) =>
      findMessageDetails(text, { sentAt, now, timeZone }).length;
    expect([read(sentAt, SEOUL), read(sentAt), read(sentAt + DAY_MS, SEOUL)]).toEqual([2, 1, 1]);
    // Clocks in New York skip from 2:00 to 3:00 that day.
    expect(find("2027-03-14 02:30", SENT, "America/New_York")).toEqual([]);
    expect(find("2027-03-14 01:30-02:30", SENT, "America/New_York")).toEqual([]);
  });

  it("opens the day, time and number the message shows, however it is written", () => {
    let seed = 20261222;
    const pick = <T>(...choices: T[]) => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return choices[(seed >>> 16) % choices.length] as T;
    };
    const below = (count: number) => pick(...Array(count).keys());
    const gap = () => (below(3) ? " " : pick("", "  ", "\u00A0", "\n", " **", "** "));
    const two = (value: number) => String(value).padStart(2, "0");
    const wrong: unknown[] = [];
    const count = { date: 0, phone: 0, address: 0, parcel: 0 };
    for (let round = 0; round < 8_000; round += 1) {
      const zone = pick(SEOUL, "America/New_York");
      const [hour, minute] = [below(24), pick(0, 0, 5, 30, 45)];
      const later = hour + 1 + below(11);
      const date = new Date(Date.UTC(2026, 11, 23 + below(88), 0, minute));
      const [year, month, day] = [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
      const weekday = "일월화수목금토"[date.getUTCDay()];
      const half = hour < 12 ? "오전" : "오후";
      const past = minute && `${gap()}${minute === 30 ? pick("30분", "반") : `${minute}분`}`;
      const clock = `${two(hour % 12 || 12)}:${two(minute)}${gap()}`;
      const [start, end] = pick(
        [`${half}${gap()}${hour % 12 || 12}시${past || ""}`, `${later % 12 || 12}시${past || ""}`],
        [`${two(hour)}:${two(minute)}`, `${two(later)}:${two(minute)}`],
        [`${clock}${pick("(", "")}${half}`],
        [`${clock}${hour < 12 ? "AM" : "p.m."}`],
      );
      const range = end && later < 24 ? pick("", "", "~", " ~ ", "부터 ", "-") : "";
      const moved = end && pick("", "", "", "", "10분 전까지", "UTC", "(현지 시각)", "20분 간격");
      const number = pick("02-1234-5678", "010-1234-5678", "01012345678", "1588-1234");
      const other = pick("", "", "", "팩스 ", " (팩스)", " 팩스", "**-5678**", "-90");
      const text = [
        pick("", "예약: ", "**안내**\n- ") + pick("", "", "", "", `${weekday}요일 `, "수요일 "),
        pick(
          `${month}월 ${day}일`,
          `${year}년${gap()}${month}월${day}일`,
          `${year}.${month}.${day}`,
        ),
        pick("", "", `(${weekday})`, `(${weekday})`, ` ${weekday}요일`, " (금)") + gap() + start,
        range && range + end,
        moved ? gap() + moved : pick("", "에 만나요", " 회의"),
        pick(", ", "\n", "\n- ", "\n2. ", ". ") + (other === "팩스 " ? other : ""),
        pick("전화 ", "문의: ", "연락처\n- ", "") + number,
        other === "팩스 " ? "" : other || pick("", "로 연락하세요", " (대표)"),
      ].join("");
      for (const detail of find(text, SENT, zone)) {
        count[detail.kind] += 1;
        const shows = (instant: Date, hours: number) =>
          wallTime(instant.getTime(), zone) === date.getTime() + hours * 3_600_000;
        if (
          detail.kind === "date"
            ? moved ||
              !shows(detail.startsAt, hour) ||
              (range && detail.text.endsWith(range + end) && !shows(detail.endsAt, later))
            : detail.kind !== "phone" || other || detail.number !== number.replaceAll("-", "")
        )
          wrong.push({ text, detail });
      }
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(Math.min(count.date, count.phone)).toBeGreaterThan(500);
  });

  it("reads dates on the phone's engine (Hermes), whose matchAll leaves out named groups", () => {
    const { matchAll } = String.prototype;
    vi.spyOn(String.prototype, "matchAll").mockImplementation(function (this: string, pattern) {
      const found = [...matchAll.call(this, pattern)];
      for (const match of found) delete match.groups;
      return found.values();
    });
    expect(find("12월 24일 오후 3시, 2026-12-28 15:00")).toHaveLength(2);
  });

  it("sends only the number to a carrier's site", () => {
    const text =
      "메모 송장 CJ대한통운 1234-5678-9012\n우체국택배 6234567890123\n로젠택배 98765432109";
    expect(find(text).map((detail) => "url" in detail && detail.url)).toEqual([
      "https://trace.cjlogistics.com/next/tracking.html?wblNo=123456789012",
      "https://service.epost.go.kr/trace.RetrieveDomRigiTraceList.comm?sid1=6234567890123",
      "https://www.ilogen.com/web/personal/trace/98765432109",
    ]);
  });

  it("titles an event with its line, unless the same time stands for two of them", () => {
    expect(find("- 치과: **12월 24일 오후 3시**")[0]).toMatchObject({
      title: "치과: 12월 24일 오후 3시",
    });
    const twice = "치과 12월 24일 오후 3시\n은행 12월 24일 오후 3시";
    expect(find(twice)).toMatchObject([{ title: "" }]);
  });

  it("looks at no more than 100 details", () => {
    const numbers = Array.from({ length: 150 }, (_, index) => `010-1234-${5000 + index}`);
    expect(find(numbers.join(", "))).toHaveLength(100);
  });

  it("runs in linear time on long and hostile messages", () => {
    const pieces =
      "010-|가나다로 |서울 중구 |12월 28일 오후 3시 |2025년 12월 28일 오후 3시\n|송장 12345678901 |12월 28일 오후 3시          ";
    for (const piece of pieces.split("|"))
      expectLinearTime(() => find(`${"가 ".repeat(50_000)}\n${piece.repeat(10_000)}`));
    expectLinearTime(() => find(`${"  \n".repeat(50_000)}02-123-4567`));
  });
});
