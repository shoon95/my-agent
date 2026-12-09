import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { AppError } from '../../core/errors.ts';

/** 호스트 이름 → IP 주소 목록. 테스트는 가짜를 넣는다. */
export type Lookup = (host: string) => Promise<string[]>;

/** 운영자 설정. allowPrivateHosts의 호스트는 내부 주소로 해석돼도 허용한다(소문자, 정확히 같을 때만). */
export type UrlPolicy = { allowHttp?: boolean; allowPrivateHosts?: readonly string[]; lookup?: Lookup };

const MAX_URL = 2048;
const LOOKUP_MS = 5000;

/**
 * 연결하면 안 되는 주소 범위. IPv4로 매핑된 IPv6(::ffff:a.b.c.d)는 BlockList가 IPv4 규칙으로 함께 본다.
 * IPv4: 이 네트워크, 사설 3개, CGNAT·Tailscale, 루프백, 링크 로컬(클라우드 메타데이터), IETF 예약, 벤치마크, 멀티캐스트, 예약·브로드캐스트
 * IPv6: ::/96(::, 루프백 ::1, IPv4 호환), 고유 로컬(Tailscale 포함), 링크 로컬, 옛 사이트 로컬, 멀티캐스트
 */
const BLOCKED = new BlockList();
const V4 =
  '0.0.0.0/8 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 192.0.0.0/24 198.18.0.0/15 224.0.0.0/4 240.0.0.0/4';
const V6 = '::/96 fc00::/7 fe80::/10 fec0::/10 ff00::/8';
for (const cidr of `${V4} ${V6}`.split(' ')) {
  const [net, prefix] = cidr.split('/') as [string, string];
  BLOCKED.addSubnet(net, Number(prefix), isIP(net) === 6 ? 'ipv6' : 'ipv4');
}

/** 공개 인터넷 주소인가. IP 형식이 아니면 false. */
export function isPublicAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 0) return false;
  return !BLOCKED.check(ip, v === 4 ? 'ipv4' : 'ipv6');
}

const INTERNAL_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa'];

/** 내부망에서만 뜻이 있는 이름인가. 점이 없는 이름(예: mate-service)은 LAN 검색 도메인으로 풀리므로 내부로 본다. */
export function isInternalName(host: string): boolean {
  return host === 'localhost' || !host.includes('.') || INTERNAL_SUFFIXES.some((s) => host.endsWith(s));
}

const systemLookup: Lookup = async (host) =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

const bad = (message: string) => new AppError('invalid', 'bad_url', message);
const blocked = () =>
  new AppError('invalid', 'private_address', '내부망(집·Tailscale·localhost) 주소로는 연결할 수 없어요.');

/**
 * 바깥 서비스 주소 검사. https만(운영자가 켜면 http도), 주소 안 아이디·비밀번호 금지,
 * 호스트를 해석한 모든 주소가 공개 주소여야 한다. 숫자 표기(2130706433, 0x7f.1 등)는 URL 해석이 IPv4로 바꿔 함께 걸린다.
 * 오류 메시지에 주소를 넣지 않는다(쿼리에 키가 들어 있을 수 있다).
 * 한계: 검사한 뒤 DNS 답이 바뀌면(재바인딩) 실제 연결은 다른 곳으로 갈 수 있다. 연결할 때 다시 검사한다.
 * 검사한 IP로 바로 붙어야 하면 checkTarget을 쓴다.
 */
export async function checkUrl(raw: unknown, policy: UrlPolicy = {}): Promise<URL> {
  return (await checkTarget(raw, policy)).url;
}

/** checkUrl과 같은 검사. 연결할 곳(checkHost의 답: 검사한 IP)을 함께 준다. */
export async function checkTarget(
  raw: unknown,
  policy: UrlPolicy = {},
): Promise<{ url: URL; address: string }> {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_URL)
    throw bad(`주소는 ${MAX_URL}자 이하 문자열이어야 해요.`);
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw bad('주소 형식이 아니에요.');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && policy.allowHttp))
    throw bad('https 주소만 쓸 수 있어요.');
  if (url.username || url.password) throw bad('주소에 아이디·비밀번호를 넣지 말고 토큰 칸을 쓰세요.');
  return { url, address: await checkHost(url.hostname, policy) };
}

/**
 * 호스트 검사: 운영자가 허용한 호스트가 아니면, IP는 공개 주소여야 하고 이름은 내부 이름이 아니며
 * 해석한 모든 주소가 공개 주소여야 한다. 통과하지 못하면 AppError를 던진다. 브라우저 요청 검사도 이 판정을 쓴다.
 * 돌려주는 값은 연결할 곳이다: 검사한 IP(이름이면 해석한 첫 주소), 운영자가 허용한 호스트면 그 이름.
 */
export async function checkHost(hostname: string, policy: UrlPolicy = {}): Promise<string> {
  const host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (policy.allowPrivateHosts?.includes(host)) return host;
  if (isIP(host)) {
    if (!isPublicAddress(host)) throw blocked();
    return host;
  }
  if (isInternalName(host)) throw blocked();
  let addrs: string[];
  try {
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('timeout')), LOOKUP_MS).unref(),
    );
    addrs = await Promise.race([(policy.lookup ?? systemLookup)(host), timeout]);
  } catch {
    throw bad('주소의 호스트를 찾을 수 없어요.');
  }
  if (!addrs.length || !addrs.every(isPublicAddress)) throw blocked();
  return addrs[0] as string;
}
