import type { Directions, MessageBlock } from "@rakazo/contracts";
import { normalizedHttpUrl } from "../primitives/egress.js";

/** 괄호와 따옴표까지 바꾼다. 그냥 두면 마크다운 링크가 주소 가운데서 끊긴다. */
const encoded = (value: string) =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/** 웹 지도의 길찾기. 출발지가 없으면 지도가 기기의 위치에서 시작한다. */
export function webDirectionsUrl({ destination, from, by }: Directions): string {
  const origin = from ? `&origin=${encoded(from)}` : "";
  return `https://www.google.com/maps/dir/?api=1${origin}&destination=${encoded(destination)}&travelmode=${by}`;
}

/** 웹 지도에서 이름이나 주소를 찾는다. */
export function webMapUrl(place: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encoded(place)}`;
}

/** 장소에 화상 회의 주소를 적었으면 뒤에 붙은 말을 뺀 그 주소. 주소로 읽을 수 없으면 null이다. */
export function placeWebLink(place: string): string | null {
  const link = /^https?:\/\/\S+/i.exec(place)?.[0];
  return link && normalizedHttpUrl(link) ? link : null;
}

/**
 * 폰의 지도 앱에서 목적지를 찾는 주소. 앞에서부터 열어 본다. 두 앱의 길찾기 주소는 좌표를 요구해
 * 이름만 받는 검색 주소를 쓴다. 검색은 출발지를 받지 못하므로, 출발지가 있으면 웹 지도로 간다.
 */
export function mapAppUrls({ destination, from }: Directions, appId: string): string[] {
  if (from) return [];
  const name = encoded(destination);
  return [`nmap://search?query=${name}&appname=${appId}`, `kakaomap://search?q=${name}`];
}

/** 단추 하나. 단추를 모르는 앱과 대화 앱에는 같은 곳을 여는 링크로 보인다. */
export function directionsBlock(directions: Directions): Extract<MessageBlock, { kind: "text" }> {
  const [from, destination] = [directions.from, directions.destination].map((name) =>
    name?.replace(/[\\`*[\]<]/g, "\\$&"),
  );
  const link = `[${destination}](${webDirectionsUrl(directions)})`;
  return { kind: "text", text: from ? `${from} – ${link}` : link, directions };
}
