"""127.0.0.1에서 RFC 3501의 글자 그대로 답하는 읽기 전용 시험 메일 서버."""

import re
import socketserver
import threading
from datetime import datetime


def part(kind, encoding, body, params=b"NIL", disposition=b"NIL", content_id=b"NIL"):
    """(BODYSTRUCTURE 조각, 보내는 글자). params와 disposition은 서버가 보내는 모양 그대로 적는다."""
    main, sub = kind.split(b"/")
    lines = b" %d" % body.count(b"\n") if main == b"text" else b""
    fields = (main, sub, params, content_id, encoding, len(body), lines, disposition)
    return b'("%s" "%s" %s %s NIL "%s" %d%s NIL %s NIL NIL)' % fields, body


def multipart(sub, *children):
    inside = b"".join(c[0] for c in children)
    return b'(%s "%s" ("boundary" "x") NIL NIL)' % (inside, sub), children


SENDER = b"From: sender@example.com\r\n"


BODY = "확인 부탁드립니다."


def message(
    subject, tree, date=b"22-Dec-2026 09:00:00 +0900", sender=SENDER, body=BODY
):
    """메일 하나. 미리보기에 쓰는 머리말과 본문, 구조, 번호마다의 글자를 함께 만든다."""
    head = sender + b"Subject: %s\r\n" % subject.encode()
    head += b"Content-Type: text/plain; charset=utf-8\r\n\r\n"
    head += body.replace("\n", "\r\n").encode()
    parts, waiting = {b"": head}, [("", tree)]
    while waiting:
        at, (_, inside) = waiting.pop()
        if isinstance(inside, tuple):
            waiting += [(f"{at}.{n}".strip("."), x) for n, x in enumerate(inside, 1)]
        else:
            parts[(at or "1").encode()] = inside
    return {"date": date, "structure": tree[0], "parts": parts}


def day(date):
    return datetime.strptime(date.split()[0].decode(), "%d-%b-%Y")


def fields(mail, names):
    """머리말에서 고른 줄만 준다. 접힌 줄은 접힌 채로 준다."""
    head = mail["parts"][b""].partition(b"\r\n\r\n")[0] + b"\r\n"
    lines = re.findall(rb"\S[^\r\n]*\r\n(?:[ \t][^\r\n]*\r\n)*", head)
    kept = [x for x in lines if x.partition(b":")[0].upper() in names.split()]
    return b"".join(kept) + b"\r\n"


class Handler(socketserver.StreamRequestHandler):
    def send(self, *data):
        self.wfile.write(b"".join(data))

    def handle(self):
        self.send(b"* OK ready\r\n")
        while line := self.rfile.readline():
            tag, _, command = line.rstrip(b"\r\n").partition(b" ")
            self.server.commands.append(command)
            if not (status := self.answer(command)):
                return
            self.send(tag, b" %s %s\r\n" % (status, self.why))

    def answer(self, command):
        server = self.server
        self.why = b"done"
        for start in server.broken:
            if command.startswith(start):
                status, self.why = server.broken.pop(start), b""
                return self.rfile.read() if status == b"STALL" else status
        if command == b"CAPABILITY":
            self.send(b"* CAPABILITY IMAP4rev1\r\n")
        elif command.startswith(b"LOGIN"):
            return server.login
        elif command.startswith(b"LIST"):
            self.send(*(b"* LIST " + line + b"\r\n" for line in server.folders))
        elif command.startswith((b"EXAMINE", b"SELECT")):
            name = command.partition(b" ")[2]
            if name == b"INBOX":
                self.mails = server.mails
            elif any(x.endswith((name, name.strip(b'"'))) for x in server.folders):
                self.mails = server.sent
            else:
                return b"NO"
            self.send(b"* %d EXISTS\r\n" % len(self.mails))
            self.send(b"* OK [UIDVALIDITY %d] valid\r\n" % server.validity)
        elif command.startswith(b"UID SEARCH"):
            since = command.partition(b" SINCE ")[2]
            found = [
                b"%d" % uid
                for uid, mail in self.mails.items()
                if not since or day(mail["date"]) >= day(since)
            ]
            self.send(b"* SEARCH ", b" ".join(found), b"\r\n")
        elif fetch := re.match(rb"UID FETCH (\S+) \(.+FIELDS \((.+?)\)", command):
            for uid in map(int, fetch[1].split(b",")):
                head = fields(mail := self.mails[uid], fetch[2])
                self.send(b"* 1 FETCH (FLAGS (\\Seen))\r\n")
                self.send(b'* 2 FETCH (UID %d INTERNALDATE "%s"' % (uid, mail["date"]))
                self.send(b" BODY[HEADER.FIELDS (%s)] " % fetch[2])
                self.send(b"{%d}\r\n" % len(head), head, b")\r\n")
        elif fetch := re.fullmatch(rb"UID FETCH (\d+) \((.+)\)", command):
            uid, item = int(fetch[1]), fetch[2]
            # 다른 기기가 읽음 표시를 바꾸면 서버가 묻지 않은 답을 끼워 보낸다.
            self.send(b"* 1 FETCH (FLAGS (\\Seen))\r\n")
            mail = self.mails.get(uid)
            if mail is None:
                return b"OK"
            if b"BODYSTRUCTURE" in item:
                if mail["structure"] == b"STALL":
                    return self.rfile.read()
                if mail["structure"] in (b"OK", b"NO", b"BAD", b""):
                    return mail["structure"]
                self.send(b'* 2 FETCH (UID %d INTERNALDATE "%s"' % (uid, mail["date"]))
                self.send(b" BODYSTRUCTURE ", mail["structure"], b")\r\n")
                return mail.get("end", b"OK")
            dated = b'INTERNALDATE "%s" ' % mail["date"] if b"DATE" in item else b""
            wanted = re.search(rb"BODY\.PEEK\[([\d.]*)\]<0\.(\d+)>$", item)
            if not (data := mail["parts"][wanted[1]][: int(wanted[2])]):
                return b"OK"
            self.send(b"* 2 FETCH (UID %d %sBODY[%s]<0> " % (uid, dated, wanted[1]))
            if wanted[1] and server.cut:
                self.send(b"{%d}\r\n" % len(data), data[: len(data) // 2])
                return b""
            self.send(b"{%d}\r\n" % len(data), data, b")\r\n")
        return b"OK"


class Server(socketserver.ThreadingTCPServer):
    """만들면 바로 켜진다. commands에는 받은 명령이 순서대로 쌓인다.

    folders는 LIST에 답할 글자 그대로다. INBOX가 아닌 폴더를 열면 sent를 준다. broken은
    {명령의 앞부분: 처음 한 번 까닭 없이 줄 답}이고, STALL이면 답하지 않는다.
    """

    daemon_threads = True

    def __init__(self, mails, validity=77):
        super().__init__(("127.0.0.1", 0), Handler)
        self.mails, self.validity = mails, validity
        self.commands, self.cut, self.login = [], False, b"OK"
        self.folders, self.sent = [b'(\\HasNoChildren) "/" "INBOX"'], {}
        self.broken = {}
        # 끌 때마다 0.5초씩 기다리지 않게 자주 본다.
        threading.Thread(target=self.serve_forever, args=(0.05,), daemon=True).start()

    def handle_error(self, *_):
        """보내는 도중에 손님이 끊는 시험이 있다."""
