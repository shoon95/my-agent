"""Read bounded previews, or one listed attachment, from an explicitly connected IMAP mailbox."""

import base64
import contextlib
import email
import email.policy
import hashlib
import imaplib
import json
import quopri
import re
import signal
import ssl
import sys
import time
import unicodedata
from email.header import decode_header
from email.parser import BytesParser
from email.utils import (
    decode_params,
    getaddresses,
    parseaddr,
    parsedate_to_datetime,
    unquote,
)
from itertools import takewhile

from payments import payment, wanted

# 이름의 끝으로 여는 방법을 정한다. 여기에 없는 형식은 받지 않는다.
KINDS = {
    **dict.fromkeys((".txt", ".csv", ".tsv", ".md", ".log", ".json", ".ics"), "text"),
    **dict.fromkeys((".jpg", ".jpeg", ".png"), "image"),
}
LIMITS = {"text": 1_000_000, "image": 5_000_000}
# 봇의 컴퓨터에서 읽을 파일은 풀지 않고 넘긴다. 상한은 앱의 파일 첨부와 같다.
WHOLE = 25 * 1024 * 1024
TEXT_CHARS = 50_000
PIXELS = 50_000_000
# 열 개만 보여 준다. 하나 더 찾아 두면 더 있다는 것을 알 수 있다.
MAX_FILES = 11
# 부호화한 78바이트에 들어가는 원래 내용의 가장 작은 크기. base64는 45자마다 줄을 바꿔도 된다.
PACKED = {b"base64": 56, b"quoted-printable": 24}
# 적혀 있을 때 믿는 문자 집합. iso-8859-1은 한글도 깨진 글자로 통과시키고 punycode는 느리다.
CHARSETS = ("euc-kr", "ks_c_5601-1987", "cp949", "iso-2022-kr", "gb2312", "gb18030")
CHARSETS += ("gbk", "big5", "shift_jis", "euc-jp", "iso-2022-jp", "windows-1252")
# 풀기 전의 상한. 넘는 구조는 버리고, 긴 이름은 자르고, 깊이 든 첨부는 뺀다.
STRUCTURE, NAME, DEPTH = 200_000, 2_000, 40
# 켜고 이만큼 지나면 첨부 목록을 그만 받는다. 앱은 38초에 이 프로그램을 끝낸다.
LIST_UNTIL = 20
LISTED = "(INTERNALDATE BODYSTRUCTURE)"
# 보낸 메일은 이때까지만 살핀다. 답이 왔는지 끝까지 보지 못했으면 아무것도 주지 않는다.
SENT_UNTIL = 30
# 결제 메일은 남은 때에 읽는다. 다 못 읽으면 이어서 읽게 어디까지 읽었는지 준다.
PAID_UNTIL, MAX_PAID = 33, 200
SUBJECT = "(BODY.PEEK[HEADER.FIELDS (SUBJECT)])"
WHOLE_MAIL = "(INTERNALDATE BODY.PEEK[]<0.131072>)"
# 끝인사의 답은 이만큼만 기다린다.
GOODBYE = 3
LINKS = "(INTERNALDATE BODY.PEEK[HEADER.FIELDS (MESSAGE-ID IN-REPLY-TO REFERENCES"
LINKS += " FROM TO CC BCC AUTO-SUBMITTED)])"
# 받는 사람이 이보다 많은 메일은 답을 기다리는 것으로 보지 않는다. 한 번에 주는 메일은 열 통이다.
PEOPLE, MAX_SENT = 3, 10
# 약속을 찾으려고 하루에 새로 읽는 보낸 메일과, 메일 하나에서 읽는 글자.
MAX_READ, WRITTEN = 20, 1500
# 답장에 딸려 온 상대의 글이 시작되는 줄. 앱마다 달라, 내 글을 조금 잃더라도 넉넉하게 자른다.
QUOTED = re.compile(
    r"^[ \t]*(?:[-_]{2}.*(?:original|forwarded|원본|전달)|(?:from|보낸 ?사람|발신) ?:"
    r"|-- ?$|(?:.*\s)?(?:wrote|작성|쓴 글) ?:[ \t]*$)",
    re.IGNORECASE | re.MULTILINE,
)
NO_REPLY = re.compile(r"(?:^|[-_.+])(?:no|do[-_.]?not)[-_.]?reply")
TOKEN = re.compile(
    rb'\s*(?:(\()|(\))|"((?:[^"\\]|\\.)*)"|\{(\d+)\}\r\n|([^\s()"{}]+))', re.DOTALL
)


class Refused(Exception):
    """The server turned this login down, so only the user can fix it."""


# 비밀번호와 상관없이 잠깐 받지 않을 때 서버가 붙이는 이유다(RFC 5530).
BUSY = re.compile(r"\[(?:UNAVAILABLE|LIMIT|INUSE|SERVERBUG)\]", re.IGNORECASE)


def sign_in(box, name, password):
    try:
        checked(box.login(name, password))
    except imaplib.IMAP4.abort:
        raise
    except imaplib.IMAP4.error as error:
        if BUSY.search(str(error)):
            raise
        raise Refused from error


def checked(result):
    if result[0] != "OK":
        raise ValueError("mail request")
    return result[1]


def opened(raw):
    """메일의 보낸 주소, 제목, 본문. HTML만 있는 메일은 본문이 비어 있다."""
    msg = BytesParser(policy=email.policy.default).parsebytes(raw)
    sender = parseaddr(str(msg.get("From", "")))[1]
    title = str(msg.get("Subject", "")).strip()
    body = msg.get_body(preferencelist=("plain",))
    text = ""
    if body is not None and not body.is_attachment():
        with contextlib.suppress(LookupError, UnicodeError, ValueError):
            text = body.get_content()
    return sender[:95], title[:150], text


def preview(raw):
    sender, title, text = opened(raw)
    return {"sender": sender, "title": title, "excerpt": " ".join(text.split())[:430]}


def written(raw):
    """제목과, 딸려 온 상대의 글을 뺀 내 글."""
    _, title, text = opened(raw)
    text = "\n".join(text.splitlines())
    if quoted := QUOTED.search(text):
        text = text[: quoted.start()]
    lines = [line for line in text.split("\n") if not line.lstrip().startswith(">")]
    return {"title": title, "text": "\n".join(lines).strip()[:WRITTEN]}


def parse(data):
    """괄호로 겹친 IMAP 답을 목록으로 바꾼다. 글자는 bytes, NIL은 None이다."""
    stack, at = [[]], 0
    while True:
        token = TOKEN.match(data, at)
        if token is None:
            raise ValueError("mail structure")
        at = token.end()
        opened, closed, quoted, literal, atom = token.groups()
        if opened:
            stack.append([])
        elif closed:
            done = stack.pop()
            if not stack:
                raise ValueError("mail structure")
            stack[-1].append(done)
            if len(stack) == 1:
                return done
        elif literal:
            stack[-1].append(data[at : at + int(literal)])
            at += int(literal)
        elif quoted is not None:
            stack[-1].append(re.sub(rb"\\(.)", rb"\1", quoted))
        else:
            stack[-1].append(None if atom.upper() == b"NIL" else atom)


def answers(rows, limit=STRUCTURE):
    """FETCH 답을 하나씩 {이름: 값}으로 바꾼다. 묻지 않은 답도 섞여 있다."""
    data = b""
    for row in rows:
        ended = not isinstance(row, tuple)
        data += (row or b"") if ended else b"\r\n".join(row)
        if len(data) > limit:
            raise ValueError("mail structure")
        if ended and data:
            values = parse(data.partition(b" ")[2])
            yield dict(zip(values[::2], values[1::2]))
            data = b""


def items(rows, limit=STRUCTURE):
    """메일 하나에 대한 답을 모은다. 지워진 메일이면 비어 있다."""
    return {name: value for x in answers(rows, limit) for name, value in x.items()}


def arrived(found):
    at = parsedate_to_datetime(found[b"INTERNALDATE"].decode())
    return int(at.timestamp() * 1000)


def decoded(data, charset=None):
    if data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return data.decode("utf-16")
    written = [charset] if charset and charset.lower() in CHARSETS else []
    for name in (*written, "utf-8-sig", "cp949"):
        with contextlib.suppress(UnicodeError):
            return data.decode(name)
    raise ValueError("mail text")


def pairs(params):
    params = params or []
    return [
        (decoded(key).lower(), decoded(value or b""))
        for key, value in zip(params[::2], params[1::2])
    ]


def filename(params, key):
    """RFC 2231과 RFC 2047로 적힌 이름을 푼다. 경로와 보이지 않는 글자는 뺀다."""
    value = dict(decode_params([("", ""), *pairs(params)])).get(key, "")
    if isinstance(value, tuple):
        value = decoded(value[2].encode("raw-unicode-escape"), value[0])
    name = "".join(
        part if isinstance(part, str) else decoded(part, charset)
        for part, charset in decode_header(unquote(value)[:NAME])
    )
    name = "".join(c for c in name if unicodedata.category(c)[0] != "C")
    return name.replace("\\", "/").rpartition("/")[2].strip()


def attachments(structure):
    """BODYSTRUCTURE에서 첨부를 찾는다. 번호는 RFC 3501의 6.4.5를 따른다."""
    found, waiting = [], [("", structure)]
    while waiting and len(found) < MAX_FILES:
        at, node = waiting.pop()
        if len(at) > DEPTH:
            continue
        if isinstance(node[0], list):
            children = takewhile(lambda x: isinstance(x, list), node)
            inner = [(f"{at}.{n}".strip("."), x) for n, x in enumerate(children, 1)]
            waiting += reversed(inner)
            continue
        # 형식마다 자리가 달라 이름으로 찾는다.
        marks = {
            x[0].lower(): x[1]
            for x in node[7:]
            if isinstance(x, list) and len(x) > 1 and isinstance(x[0], bytes)
        }
        extra = marks.get(b"attachment") or marks.get(b"inline")
        name = filename(extra, "filename") or filename(node[2], "name")
        # 본문에 끼워 넣은 그림은 첨부가 아니다.
        embedded = node[0].lower() == b"image" and node[3]
        if b"attachment" not in marks and (embedded or not name):
            continue
        encoding = (node[5] or b"").lower()
        size = int(node[6]) * PACKED.get(encoding, 78) // 78
        kind = KINDS.get("".join(name.lower().rpartition(".")[1:]), "unsupported")
        if size > LIMITS.get(kind, size):
            kind = "big"
        # 여는 쪽은 이름의 끝으로 형식을 안다. 긴 이름은 가운데를 줄인다.
        if len(name) > 120:
            name = name[:109] + "…" + name[-10:]
        name = name or "이름 없는 파일"
        file = {"part": at or "1", "name": name, "size": size, "kind": kind}
        found.append((file, encoding, dict(pairs(node[2])).get("charset")))
    return found


def within(box, seconds, work):
    """seconds 안에 work를 돌린다. 여기서 난 오류로는 work가 하던 일만 잃는다."""

    def stop(*_):
        raise TimeoutError

    signal.signal(signal.SIGALRM, stop)
    with contextlib.suppress(Exception):
        try:
            # 이미 지났으면 여기서 오류가 난다.
            signal.setitimer(signal.ITIMER_REAL, seconds)
            return work()
        finally:
            signal.setitimer(signal.ITIMER_REAL, 0)
    # 더 쓸 수 없는 연결이라 닫는다. 끝인사는 답을 기다리지 않고 바로 실패한다.
    with contextlib.suppress(OSError):
        box.shutdown()


def add_files(box, mails, validity):
    """미리보기에 첨부 목록을 붙인다."""
    for uid, mail in mails:
        try:
            found = items(checked(box.uid("FETCH", uid, LISTED)))
            files = [f for f, *_ in attachments(found[b"BODYSTRUCTURE"])]
            when = {"validity": validity, "at": arrived(found)}
            # 거절된 답은 남아 있다가 다음 답에 섞인다.
            if files and found.get(b"UID") == uid:
                mail.update(uid=uid.decode(), files=files, **when)
        except Exception as error:
            # 시간이 다 됐거나 답이 끝나지 않은 연결이다.
            if box.tagged_commands or isinstance(error, (OSError, box.abort)):
                raise


def sent_folder(box):
    """보낸 편지함의 이름을 서버가 쓰는 글자 그대로 준다. 이름으로 짐작하지 않는다."""
    for row in checked(box.list()):
        line = b"\r\n".join(row) if isinstance(row, tuple) else row
        if not line:
            continue
        marks, _, name = parse(b"(" + line + b")")
        if b"\\sent" in (mark.lower() for mark in marks):
            return b'"' + re.sub(rb'(["\\])', rb"\\\1", name) + b'"'


def letter(found):
    """머리말에서 메일의 번호, 이어진 메일의 번호, 주고받은 사람만 꺼낸다."""
    # 고른 머리말은 이름이 괄호에서 나뉘어 값이 "]" 뒤에 온다.
    head = email.message_from_bytes(found[b"]"])

    def values(*names):
        return ", ".join(str(x) for name in names for x in head.get_all(name, []))

    def people(*names):
        pairs = getaddresses([values(*names)])
        return [address.lower() for _, address in pairs if "@" in address]

    number = re.compile(r"<[^<>\s]+>")
    return {
        "uid": found[b"UID"],
        "at": arrived(found),
        "id": "".join(number.findall(values("Message-ID"))[:1]),
        "refs": number.findall(values("References", "In-Reply-To")),
        "by": people("From"),
        "to": people("To", "Cc"),
        "bcc": people("Bcc"),
        "auto": values("Auto-Submitted").strip().lower() not in ("", "no"),
    }


def numbers(box, since):
    """연 폴더에 since 뒤로 들어온 메일의 번호."""
    # 서버는 자기 시간대의 날짜로 찾으므로 하루 넉넉하게 묻는다.
    day = time.strftime("%d-%b-%Y", time.gmtime(since / 1000 - 86_400))
    return (checked(box.uid("SEARCH", None, "SINCE", day))[0] or b"").split()


def letters(box, since):
    """연 폴더에 since 뒤로 들어온 메일을 모두 준다."""
    uids, found = numbers(box, since), []
    for n in range(0, len(uids), 200):
        rows = checked(box.uid("FETCH", b",".join(uids[n : n + 200]), LINKS))
        found += [letter(row) for row in answers(rows) if b"]" in row]
    return found


def digest(number):
    return hashlib.sha256(number.encode()).hexdigest()


def first(people):
    """받는 사람 가운데 첫 사람. 여럿이면 몇 명 더 있는지 함께 적는다."""
    rest = len(people) - 1
    return people[0][:95] + (f" 외 {rest}명" if rest else "")


def add_sent(box, mails, mine, since, until, done, after, read, told=()):
    """내가 보냈고 받은 편지함에서 답을 보지 못한 메일을 오래된 것부터 붙인다.

    같은 대화에 내가 다시 썼으면 나중 것만 본다. done은 다시 주지 않을 메일의 id다.
    그 가운데 답이 왔거나 내가 다시 쓴 메일의 id는 answered로 준다. told는 목록에 남은 메일이다.
    since보다 먼저 보내 여기서 읽지 않는 것도, 대화의 첫 메일에 이어 쓴 것이 오면 알아본다.
    그 뒤에는 after부터 보낸 메일을, 답이 왔는지와 상관없이 내 글과 함께 붙인다.
    read는 after와 같은 때에 보낸 것 가운데 이미 준 메일이다.
    """
    folder = sent_folder(box)
    if folder is None:
        return
    received = letters(box, since)
    checked(box.select(folder, readonly=True))
    sent = sorted(letters(box, since), key=lambda mail: mail["at"])
    me = {mine.lower(), *(address for mail in sent for address in mail["by"])}
    others = [x for x in received if not x["auto"] and not me.intersection(x["by"])]
    # 메일마다, 그 메일에 이어 쓴 것 가운데 가장 늦은 때.
    latest = {}
    for mail in sent + others:
        for ref in mail["refs"]:
            latest[ref] = max(latest.get(ref, 0), mail["at"])
    seen, once = set(), []
    for mail in sent:
        mail["to"] = [address for address in mail["to"] if address not in me]
        mail["all"] = {*mail["to"], *mail["bcc"]} - me
        if (
            mail["id"]
            # 같은 메일이 보낸 편지함에 두 번 들어 있을 수 있다.
            and mail["id"] not in seen
            and mail["to"]
            and not mail["auto"]
            and not any(NO_REPLY.search(address) for address in mail["all"])
        ):
            seen.add(mail["id"])
            once.append(mail)
    moved = {digest(ref) for ref in latest}
    for mail in once:
        if any(latest[ref] > mail["at"] for ref in mail["refs"]):
            moved.add(digest(mail["id"]))
    threads = {digest(ref): at for ref, at in latest.items()}
    moved |= {x["id"] for x in told if threads.get(x["thread"], 0) > x["at"]}
    if answered := sorted(moved.intersection(done)):
        mails.append({"answered": answered})
    left = MAX_SENT
    for mail in once:
        key = digest(mail["id"])
        if (
            left
            and key not in done
            and key not in moved
            and since <= mail["at"] < until
            and len(mail["all"]) <= PEOPLE
            and (found := peek(box, mail["uid"], preview))
        ):
            text = {"title": found["title"], "excerpt": found["excerpt"]}
            text["thread"] = digest((mail["refs"] or [mail["id"]])[0])
            mails.append({"id": key, "to": first(mail["to"]), "at": mail["at"], **text})
            left -= 1
    fresh = [
        mail
        for mail in once
        if mail["at"] >= after and digest(mail["id"]) not in read
    ]
    for mail in fresh[:MAX_READ]:
        if found := peek(box, mail["uid"], written):
            thread = (mail["refs"] or [mail["id"]])[0]
            links = {"mail": digest(mail["id"]), "thread": digest(thread)}
            to = first(mail["to"])
            mails.append({"to": to, "at": mail["at"], **links, **found})


def unbroken(work, *given):
    """깨진 메일 하나가 날마다 나머지를 막지 않게, 읽지 못하는 메일은 없는 것으로 본다."""
    try:
        return work(*given)
    except TimeoutError:
        raise
    except Exception:
        return None


def add_payments(box, mails, validity, since, read):
    """받은 편지함의 결제 메일에서 읽은 것을 붙인다.

    전에 읽은 뒤로 온 메일을 먼저 읽고, 남은 때에 그 앞의 메일을 새것부터 거슬러 읽는다.
    """
    checked(box.select("INBOX", readonly=True))
    uids = sorted(map(int, numbers(box, since)))
    if read.get("validity") != validity:
        last = max(uids, default=0)
        read = {"validity": validity, "low": last + 1, "high": last}
    found = {"paid": [], **read}
    mails.append(found)
    later = [uid for uid in uids if uid > read["high"]]
    before = [uid for uid in reversed(uids) if uid < read["low"]]
    left = MAX_PAID
    for side, rest in (("high", later), ("low", before)):
        for n in range(0, len(rest), 200):
            part = rest[n : n + 200]
            rows = checked(box.uid("FETCH", ",".join(map(str, part)), SUBJECT))
            heads = {int(x[b"UID"]): x[b"]"] for x in answers(rows) if b"]" in x}
            for uid in part:
                if unbroken(wanted, heads.get(uid, b"")):
                    if not left:
                        return
                    left -= 1
                    mail = items(checked(box.uid("FETCH", str(uid), WHOLE_MAIL)))
                    bill = lambda: payment(mail[b"BODY[]<0>"], arrived(mail))
                    if (row := unbroken(bill)) and row["at"] >= since:
                        found["paid"].append(row)
                found[side] = uid


def dimensions(data):
    """PNG와 JPEG의 가로와 세로를 읽는다. 둘 다 아니거나 그림의 끝이 없으면 (0, 0)이다."""
    end = data.find(b"IEND", data.find(b"IDAT"))
    if data[:8] == b"\x89PNG\r\n\x1a\n" and data[12:16] == b"IHDR" and end > 0:
        return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")
    at = 2 if data[:2] == b"\xff\xd8" else len(data)
    while at + 9 <= len(data) and data[at] == 0xFF:
        marker = data[at + 1]
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            if data.find(b"\xff\xd9", data.find(b"\xff\xda", at)) < 0:
                break
            height, width = data[at + 5 : at + 7], data[at + 7 : at + 9]
            return int.from_bytes(width, "big"), int.from_bytes(height, "big")
        at += 2 + int.from_bytes(data[at + 2 : at + 4], "big")
    return 0, 0


def attachment(box, uid, wanted, whole=False):
    """목록에 있던 첨부 하나의 내용을 준다. 열 수 없으면 이유만 준다.

    whole이면 형식을 보지 않고 그대로 준다. 받을 형식은 부르는 쪽이 먼저 고른다.
    """
    found = items(checked(box.uid("FETCH", uid, LISTED))).get(b"BODYSTRUCTURE")
    for file, encoding, charset in attachments(found) if found else []:
        if file == wanted:
            break
    else:
        return {"problem": "gone"}
    kind = file["kind"]
    limit = WHOLE if whole else LIMITS.get(kind)
    if limit is None:
        return {"problem": kind}
    # 적힌 크기가 틀려도 상한을 넘겼다고 알 만큼까지만 받는다.
    most = limit * 78 // PACKED.get(encoding, 78) + 1
    item = f"(BODY.PEEK[{file['part']}]<0.{most}>)"
    answer = items(checked(box.uid("FETCH", uid, item)), most + STRUCTURE)
    data = next((v or b"" for k, v in answer.items() if k.startswith(b"BODY[")), None)
    if data is None:
        return {"problem": "gone"}
    if len(data) == most:
        return {"problem": "big"}
    try:
        ways = {b"base64": base64.b64decode, b"quoted-printable": quopri.decodestring}
        data = ways.get(encoding, bytes)(data)
        if len(data) > limit:
            return {"problem": "big"}
        if whole:
            return {"data": base64.b64encode(data).decode()}
        if kind == "text":
            text = decoded(data, charset)
            if "\0" in text:
                return {"problem": "broken"}
            return {"text": text[:TEXT_CHARS], "cut": len(text) > TEXT_CHARS}
    except ValueError:
        return {"problem": "broken"}
    width, height = dimensions(data)
    if not width * height:
        return {"problem": "broken"}
    if width * height > PIXELS:
        return {"problem": "big"}
    return {"image": base64.b64encode(data).decode()}


def fetch(config, client=imaplib.IMAP4_SSL):
    started = time.monotonic()
    if not re.fullmatch(r"[A-Za-z0-9._-]{2,50}@naver[.]com", config["mail"]):
        raise ValueError("mail")
    box = client(
        "imap.naver.com", 993, ssl_context=ssl.create_default_context(), timeout=13
    )
    try:
        return read(box, config, started)
    finally:
        # 답을 준 뒤 먼저 끊거나 끝인사에 답하지 않는 서버도 있다. 그래도 결과는 그대로다.
        within(box, GOODBYE, box.logout)


def peek(box, uid, read):
    """메일 앞부분을 받아 read로 읽는다. 그사이 지워졌으면 없다."""
    for row in checked(box.uid("FETCH", uid, "(BODY.PEEK[]<0.16384>)")):
        if isinstance(row, tuple) and isinstance(row[1], bytes):
            return read(row[1][:16384])


def read(box, config, started):
    sign_in(box, config["mail"].split("@")[0], config["password"])
    checked(box.select("INBOX", readonly=True))
    # 이 값이 바뀌면 전에 받은 메일 번호가 다른 메일을 가리킬 수 있다.
    validity = (box.response("UIDVALIDITY")[1][0] or b"").decode()
    if "file" in config:
        if config["validity"] != validity:
            return {"problem": "gone"}
        whole = config.get("whole", False)
        return attachment(box, config["uid"], config["file"], whole)
    needle = config.get("query", "")
    if needle:
        # imaplib sends the search literal after the server continuation.
        box.literal = needle.encode("utf8")
        matches = checked(box.uid("SEARCH", "CHARSET", "UTF-8", "SUBJECT"))
    else:
        matches = checked(box.uid("SEARCH", None, "ALL"))
    results = []
    for uid in reversed(matches[0].split()[-8:]):
        if not uid.isdigit():
            continue
        if mail := peek(box, uid, preview):
            results.append((uid, mail))

    def left(until):
        return until - (time.monotonic() - started)

    within(box, left(LIST_UNTIL), lambda: add_files(box, results, validity))
    mails = [mail for _, mail in results]
    if ask := config.get("sent"):
        mine = config["mail"]
        within(box, left(SENT_UNTIL), lambda: add_sent(box, mails, mine, **ask))
    if ask := config.get("paid"):
        within(box, left(PAID_UNTIL), lambda: add_payments(box, mails, validity, **ask))
    return mails


if __name__ == "__main__":
    try:
        print(json.dumps(fetch(json.load(sys.stdin)), ensure_ascii=False))
    except Refused:
        sys.exit(2)
    except (imaplib.IMAP4.error, OSError, ValueError, TypeError, KeyError, EOFError):
        sys.exit(3)
