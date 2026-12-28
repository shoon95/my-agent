import { describe, expect, it } from "vitest";
import { labelledClient, shownSecrets } from "./labelled-client.js";

const secret = "f3a9c1d27b8e4f60a1b2c3d4e5f60718";
const read = (tree: string, elements: Array<{ name: string; value?: string }> = []) => {
  const { ids, secrets } = labelledClient({
    url: "https://acme.example/apps/1",
    tree,
    elements: elements.map((item, i) => ({ ref: `e${i}`, role: "textbox", ...item })),
  });
  return { ids: [...ids], secrets: [...secrets] };
};

describe("labelledClient", () => {
  it("여러 서비스의 화면 모양에서 이름표 옆의 값을 읽는다", () => {
    const both = { ids: ["1203456789012345"], secrets: [secret] };
    expect(read(`Client ID\n1203456789012345\nClient secret\n${secret}\nReset`)).toEqual(both);
    expect(read(`Client ID: 1203456789012345\nClient Secret: ${secret}`)).toEqual(both);
    expect(read(`클라이언트 ID\t1203456789012345\n클라이언트 시크릿\n복사\n${secret}`)).toEqual(
      both,
    );
    expect(
      read("Basic information", [
        { name: "Client ID", value: "1203456789012345" },
        { name: "Client Secret", value: secret },
      ]),
    ).toEqual(both);
  });

  it("다른 번호나 다른 비밀 값이 함께 있어도 클라이언트의 것만 읽는다", () => {
    const page = `App ID\nA0123456789\nClient ID\n1234567890.1234567890123\nClient Secret\n${secret}\nSigning Secret\n${"9".repeat(32)}\nVerification Token\nabcdef1234567890abcdef`;
    expect(read(page)).toEqual({ ids: ["1234567890.1234567890123"], secrets: [secret] });
  });

  it("/로 시작하는 base64 비밀 값도 읽는다", () => {
    const base64 = "/Qx3k9Zb+7aLmN0pRsTuVwXyZ1234567890abcdEFGH=";
    expect(read(`Client secret\n${base64}`).secrets).toEqual([base64]);
  });

  it("숫자가 없어 저장하지 않는 값도, 비밀 값의 이름표 옆이면 가린다", () => {
    const letters = "aBcDeFgH".repeat(4);
    const read = (tree: string, elements: Array<{ name: string; value: string }> = []) =>
      shownSecrets({
        url: "https://acme.example/apps/1",
        tree,
        elements: elements.map((item, i) => ({ ref: `e${i}`, role: "textbox", ...item })),
      });
    const shown = (...page: Parameters<typeof read>) => {
      const { secrets, words } = read(...page);
      return [...secrets, ...words];
    };
    expect(shown(`Client ID\n1203456789012345\nClient secret\nCopy\n${letters}`)).toEqual([
      letters,
    ]);
    expect(shown("App", [{ name: "Client secret", value: letters }])).toContain(letters);
    for (const value of ["abcdef123,456xyz789", "Ab!defghijklmnopqrstuvwxyz$12345", "s3cr3t!"])
      expect(shown("App", [{ name: "Client secret", value }])).toEqual([value]);
    expect(shown("Client secret: s3cr3t!")).toEqual(["s3cr3t!"]);
    for (const tree of [
      "Client secret: aBcDeFgHiJkL",
      "Client secret\naBcDeFgHiJkL",
      "Client secret\nCopy\naBcDeFgHiJkL",
      "Client secret: aBcDeFgHiJkL Copy",
      "Client secret: aBcDeFgHiJkL Copy to clipboard",
    ])
      expect(shown(tree)).toEqual(["aBcDeFgHiJkL"]);
    for (const copy of ["Copy", "Copy to clipboard"])
      for (const gap of [": ", "\n"])
        for (const value of ["abcdefghijkl", "Abcdefghijkl", "ABCDEFGHIJKL"])
          expect(shown(`Client secret${gap}${value} ${copy}`)).toEqual([value]);
    for (const line of ["값:abcdefghijkl", "값：abcdefghijkl", "abcdefghijkl입니다"])
      expect(shown(`Client secret\n${line}`)).toEqual(["abcdefghijkl"]);
    // 값이 단추 이름 안에 있어도 가린다.
    for (const name of [
      "Abcdefghijkl",
      "Abcdefghijkl Copy",
      "Copy Abcdefghijkl to clipboard",
      "Copy to clipboard: Abcdefghijkl",
    ])
      expect(shown(`Client secret\n${name}`, [{ name, value: "" }])).toEqual(["Abcdefghijkl"]);
    expect(shown("Client secret: (Abcdefghijkl).")).toContain("Abcdefghijkl");
    // 값인지 설명인지 알 수 없는 긴 말은, 봇의 답장까지 가리지 않게 따로 준다.
    expect(read("Client secret\nHidden for security since yesterday")).toEqual({
      secrets: [],
      words: ["security", "yesterday"],
    });
    // 바로 뒤의 단추 이름은 가리면 봇이 단추를 찾지 못한다.
    for (const name of ["Generate", "Generate new secret", "クライアントシークレットを表示"])
      expect(shown(`Client secret\n${name}`, [{ name, value: "" }])).toEqual([]);
    expect(shown("Client secret\nNever share this value with anyone")).toEqual([]);
    // 화면의 글자에는 칸의 값이 앞부분만 나온다.
    const long = "aB3!".repeat(32);
    expect(shown("App", [{ name: "Client secret", value: long }])).toEqual([
      long,
      long.slice(0, 100),
    ]);
    expect(shown("Client secret: Ab!defghijklmnopqrs$12345")).toContain(
      "Ab!defghijklmnopqrs$12345",
    );
    expect(shown("Client secret\nSee https://docs.acme.example/v2/auth")).toEqual([]);
  });

  it("입력칸의 값은 전체가 맞을 때만 읽는다", () => {
    const value = "abcdef1234567890,xyz";
    expect(read("App", [{ name: "Client secret", value }]).secrets).toEqual([]);
  });

  it("이름표와 값 사이의 안내 주소, 시각, 규격 이름은 값으로 읽지 않는다", () => {
    for (const note of [
      "Created 2026-12-28T15:09:02Z",
      "See https://docs.acme.example/v2/auth",
      "Used by OAuth2 at 15:09:02",
      "/docs/api/v2/client-secrets",
      "Rotated by build-2026-release-0042",
    ])
      expect(
        read(`Client ID\n${note}\n1203456789012345\nClient secret\n${note}\n${secret}`),
      ).toEqual({ ids: ["1203456789012345"], secrets: [secret] });
  });

  it("가리거나 줄인 값과, 이름표만 있고 값이 없는 칸은 읽지 않는다", () => {
    for (const hidden of [
      "••••••••••••••••••••",
      "f3a9c1d27b8e4f60…",
      "f3a9c1d2...4f60a1b2",
      "Show",
    ])
      expect(read(`Client secret\n${hidden}\nClient ID\n1203456789012345`).secrets).toEqual([]);
    // 본문이 잘렸으면 마지막 값은 앞부분만 보이는 것일 수 있다.
    const text = `Client secret\n${secret}`;
    expect(
      read(`[page text: showing first ${text.length} of 9000 characters]\n${text}`).secrets,
    ).toEqual([]);
  });
});
