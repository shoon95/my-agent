"""결제 메일에서 보낸 곳, 금액, 날짜만 읽는다. 제목과 본문은 돌려주지 않는다."""

import email.policy
import html
import re
import unicodedata
from email.parser import BytesParser
from email.utils import parseaddr, parsedate_to_datetime


def words(*patterns):
    return re.compile("|".join(patterns), re.IGNORECASE)


# 제목만 보고 본문을 받을 메일을 고른다.
BILL = words(
    r"결제|영수증|청구|납부|출금|구독|정기|이용권|이용료|멤버십|갱신|환불|해지|승인 ?취소",
    r"receipt|invoice|payment|billing|subscription|membership|renew|refund|charged",
)
# 광고이거나, 아직 결제하지 않았거나, 물건이 오가는 메일.
OTHER = words(
    r"광고|할인|쿠폰|혜택|이벤트|특가|무료|배송|발송|실패|거절|미납|예정|만료",
    r"% ?off|\bsale\b|\boffer|shipp|deliver|fail|declin|unsuccessful|upcoming|expir",
    r"remind",
)
REFUND = words(r"환불|(?:결제|승인).{0,6}취소", r"refund")
# 금액이 없어도 그곳의 정기 결제가 끝났다는 말.
ENDED = words(
    r"해지|(?:구독|멤버십|정기 ?결제|이용권).{0,8}취소",
    r"(?:subscription|membership|plan).{0,20}cancel",
    r"cancel.{0,20}(?:subscription|membership|plan)",
)
PAID = words(
    r"결제[가를이]? ?(?:완료|되었|됐|하셨|일|수단|금액|내역)|영수증|승인|청구서",
    r"(?:청구|납부|출금) ?(?:되|완료|금액|내역)|receipt|\bpaid\b|charged|invoice|\btotal\b",
)
# 낸 메일에도 있는 다음 결제 안내.
NEXT = words(r"다음 ?(?:정기|자동|구독)? ?(?:결제|청구|출금)(?: ?예정)?(?: ?금액)?")
# 내지 않았다는 말. 낸 메일에도 있는 "결제 실패 시"와 "결제하지 않았다면"은 뺀다.
UNPAID = words(
    r"(?:결제|승인|출금|이체|납부)[가이에를]? ?(?:실패|거절)(?! ?(?:시|하[면는]|할|될))",
    r"(?:결제|승인|출금|이체|납부)[가이를을]? ?(?:정상(?:적으로)? ?)?"
    r"(?:(?:완료|처리|승인)[가이를을]? ?)?[되하]지 ?(?:않|못)[았했](?!다면|으면|을)",
    r"미납 ?(?:되었|됐|입니다|이에요|상태)",
    r"(?:결제|청구|출금|납부)[될할가이]? ?예정",
    r"(?:payment|charge|card) (?:has |was |is )?(?:failed|declined|unsuccessful)",
    r"(?:unable to|could ?n[o']t|could not) (?:process|charge|collect)",
    r"upcoming (?:payment|charge|invoice)|\bunpaid\b|\bnot (?:been |yet )*paid\b",
    r"you paid:? ?\$?0(?:\.00)?(?![.,]?\d)|(?<![\w.,])0(?:\.00)? (?:was|has been) paid",
)
# UNPAID와 DONE은 금액을 줄여 쓴 글에서 찾는다. 0이면 $0, 아니면 $1이다.
DONE = words(
    r"(?:결제|승인|출금|납부)[가를이]? ?(?:완료(?![되하]지|하|를)|되었|됐)",
    r"승인 ?번호\W{0,3}\d|\b(?:been|was|status:?) paid\b|you paid:? ?\$1",
    r"thank you for your (?:payment|purchase)",
)
REGULAR = words(
    r"정기 ?(?:결제|구독|배송)|자동 ?(?:결제|갱신|이체)|월 ?(?:회비|구독|이용료)",
    r"구독 ?(?:료|기간|상품|요금|갱신|결제)|다음 ?(?:결제|청구|갱신)|매[월달년]",
    r"갱신일|\d일에 (?:자동 )?갱신|auto(?:matically)?[ -]?renew|recurring",
    r"renews? (?:on|automatically|\w+ \d)|next (?:billing|payment|charge)",
    r"(?:your|monthly|annual|yearly) subscription",
    r"subscription (?:to|fee|plan|period|renew)",
)
REGULAR_TITLE = words("구독|멤버십|subscription|membership")
NUMBER = r"\d{1,3}(?:,\d{3}){1,4}(?:\.\d\d)?|\d{1,12}(?:\.\d\d)?"
# 앞에 빼기가 붙은 것은 깎아 준 금액이다.
MONEY = re.compile(
    rf"(?<![\w.,*−–-])(?<![−–-] )(?:(₩|KRW|US\$|\$|USD|€|EUR|£|GBP|¥|JPY) ?({NUMBER})"
    rf"|({NUMBER}) ?(원|KRW|USD|달러|EUR|유로|GBP|JPY|엔))(?![,.]?\d)"
)
CURRENCY = {"₩": "KRW", "원": "KRW", "US$": "USD", "$": "USD", "달러": "USD"}
CURRENCY |= {"€": "EUR", "유로": "EUR", "£": "GBP", "¥": "JPY", "엔": "JPY"}
# 금액 바로 앞의 말. 뒤에 있는 묶음일수록 낸 돈에 가깝고, 첫 묶음은 낸 돈이 아니다.
LABEL = words(
    r"(할인|쿠폰|공급가|소계|포인트|적립|잔액|한도|정가|배송비"
    rf"|{NEXT.pattern}"
    r"|sub-?total|discount|saving|credit|balance"
    r"|(?<!incl\. )(?<!cluding )(?:부가세|부가가치세|세금|세액|vat|tax)"
    r"(?! ?(?:포함|incl)))",
    r"(금액|요금|회비|이용료|구독료|가격|price|amount)",
    r"(합계|총계|총액|total)",
    r"((?:결제|청구|납부|출금) ?(?:금액|요금|액)"
    r"|(?:amount|total) (?:paid|charged|billed)|grand total|you paid)",
)
# 금액의 말은 이만큼 앞까지만 본다. 이름은 이만큼만 쓴다.
NEAR, NAME = 40, 30


def subject(message):
    return unicodedata.normalize("NFKC", str(message.get("Subject", "")))


def wanted(head):
    """머리말의 제목이 결제, 환불, 해지를 알리는지."""
    title = subject(BytesParser(policy=email.policy.default).parsebytes(head))
    return bool(BILL.search(title)) and not OTHER.search(title)


def plain(text):
    """HTML에서 보이는 글만 남긴다."""
    parts, hidden = [], ""
    for piece in text.split("<"):
        tag, closed, shown = piece.partition(">")
        name = re.match(r"/?\w*", tag)[0].lower()
        if hidden:
            hidden = "" if name == "/" + hidden else hidden
        elif name in ("style", "script", "title"):
            hidden = name
        if not hidden:
            parts.append(shown if closed else "")
    return html.unescape(" ".join(parts))


def texts(message):
    """글로 된 본문, 그다음 HTML 본문. 글에는 금액이 없고 HTML에만 있는 메일이 있다."""
    for kind in ("plain", "html"):
        body = message.get_body((kind,))
        if body is None or body.is_attachment():
            continue
        text = body.get_content()
        text = unicodedata.normalize("NFKC", plain(text) if kind == "html" else text)
        yield " ".join(text.split())


def amount(text):
    """낸 돈을 (100분의 1 단위 금액, 통화)로 준다. 어느 것이 낸 돈인지 모르면 없다."""
    best, found, end, seen = -1, None, 0, set()
    for match in MONEY.finditer(text):
        sign, first, second, unit = match.groups()
        value = round(float((first or second).replace(",", "")) * 100)
        name = sign or unit
        money = (value, CURRENCY.get(name, name))
        near = text[max(end, match.start() - NEAR) : match.start()]
        end, rank = match.end(), 0.5
        for label in LABEL.finditer(near):
            rank = label.lastindex - 1
        if not rank or not 0 < value < 10**11:
            continue
        seen.add(money)
        if rank > best:
            best, found = rank, money
    return found if best >= 1 or len(seen) == 1 else None


def sender(message):
    """보낸 곳의 이름과 도메인. 이름은 남이 정한 글이라 글자와 길이를 줄인다."""
    name, address = parseaddr(str(message.get("From", "")))
    host = address.rpartition("@")[2].lower()
    if len(host) > 60 or not re.fullmatch(r"[a-z0-9-]+(?:\.[a-z0-9-]+)+", host):
        return None
    country = re.search(r"\.(?:co|or|ne|go|com|net)\.[a-z]{2}$", host)
    domain = ".".join(host.split(".")[-3 if country else -2 :])
    name = unicodedata.normalize("NFKC", name)
    name = "".join(c if c.isalnum() or c in " .&+-()" else " " for c in name)
    return " ".join(name.split())[:NAME].strip() or domain, domain


def payment(raw, arrived):
    """결제나 해지를 알리는 메일이면 보낸 곳, 금액, 통화, 때, 종류. arrived는 받은 때(ms)다."""
    message = BytesParser(policy=email.policy.default).parsebytes(raw)
    title, place = subject(message), sender(message)
    if not place:
        return None
    at = arrived
    if date := message.get("Date"):
        # 옮겨 온 메일은 받은 때가 옮긴 때다. 보낸 때는 남이 적은 것이라 뒤로는 믿지 않는다.
        at = min(at, int(parsedate_to_datetime(str(date)).timestamp() * 1000))
    ended, refund = ENDED.search(title), REFUND.search(title)
    money, text = None, ""
    for text in texts(message):
        if money := amount(text):
            break
    whole = title + " " + text
    # "not paid"의 paid처럼 내지 않았다는 말에 든 낱말은 낸 근거가 아니다.
    short = lambda match: "$1" if re.search("[1-9]", match[0]) else "$0"
    now = MONEY.sub(short, NEXT.sub("", whole))
    rest = UNPAID.sub(" ", now)
    sure = re.search("영수증|receipt", title, re.IGNORECASE) or DONE.search(rest)
    paid = PAID.search(whole) and (sure or rest == now)
    if not money and not ended or not (ended or refund or paid):
        return None
    regular = REGULAR.search(whole) or REGULAR_TITLE.search(title)
    kind = "ended" if ended or refund else "regular" if regular else "paid"
    names = ("name", "domain", "amount", "currency", "at", "kind")
    return dict(zip(names, (*place, *(money or (0, "")), at, kind)))
