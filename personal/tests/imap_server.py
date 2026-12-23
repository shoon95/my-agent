"""127.0.0.1에서 RFC 3501의 글자 그대로 답하는 읽기 전용 시험 메일 서버."""

import re
import socketserver
import threading


def part(kind, encoding, body, params=b"NIL", disposition=b"NIL", content_id=b"NIL"):
    """(BODYSTRUCTURE 조각, 보내는 글자). params와 disposition은 서버가 보내는 모양 그대로 적는다."""
    main, sub = kind.split(b"/")
    lines = b" %d" % body.count(b"\n") if main == b"text" else b""
    fields = (main, sub, params, content_id, encoding, len(body), lines, disposition)
    return b'("%s" "%s" %s %s NIL "%s" %d%s NIL %s NIL NIL)' % fields, body


def multipart(sub, *children):
    inside = b"".join(c[0] for c in children)
    return b'(%s "%s" ("boundary" "x") NIL NIL)' % (inside, sub), children


def message(subject, tree, date=b"22-Dec-2026 09:00:00 +0900"):
    """메일 하나. 미리보기에 쓰는 머리말과 본문, 구조, 번호마다의 글자를 함께 만든다."""
    head = b"From: sender@example.com\r\nSubject: %s\r\n" % subject.encode()
    head += b"Content-Type: text/plain; charset=utf-8\r\n\r\n"
    head += "확인 부탁드립니다.".encode()
    parts, waiting = {b"": head}, [("", tree)]
    while waiting:
        at, (_, inside) = waiting.pop()
        if isinstance(inside, tuple):
            waiting += [(f"{at}.{n}".strip("."), x) for n, x in enumerate(inside, 1)]
        else:
            parts[(at or "1").encode()] = inside
    return {"date": date, "structure": tree[0], "parts": parts}


class Handler(socketserver.StreamRequestHandler):
    def send(self, *data):
        self.wfile.write(b"".join(data))

    def handle(self):
        self.send(b"* OK ready\r\n")
        while line := self.rfile.readline():
            tag, _, command = line.rstrip(b"\r\n").partition(b" ")
            if literal := re.search(rb"\{(\d+)\}$", command):
                self.send(b"+ go\r\n")
                command += self.rfile.read(int(literal[1])) + self.rfile.readline()
            self.server.commands.append(command)
            if not (status := self.answer(command)):
                return
            self.send(tag, b" %s done\r\n" % status)

    def answer(self, command):
        server = self.server
        if command == b"CAPABILITY":
            self.send(b"* CAPABILITY IMAP4rev1\r\n")
        elif command.startswith(b"LOGIN"):
            return server.login
        elif command.startswith((b"EXAMINE", b"SELECT")):
            self.send(b"* %d EXISTS\r\n" % len(server.mails))
            self.send(b"* OK [UIDVALIDITY %d] valid\r\n" % server.validity)
        elif command.startswith(b"UID SEARCH"):
            self.send(b"* SEARCH ", b" ".join(b"%d" % u for u in server.mails), b"\r\n")
        elif fetch := re.fullmatch(rb"UID FETCH (\d+) \((.+)\)", command):
            uid, item = int(fetch[1]), fetch[2]
            # 다른 기기가 읽음 표시를 바꾸면 서버가 묻지 않은 답을 끼워 보낸다.
            self.send(b"* 1 FETCH (FLAGS (\\Seen))\r\n")
            mail = server.mails.get(uid)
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
            wanted = re.fullmatch(rb"BODY\.PEEK\[([\d.]*)\]<0\.(\d+)>", item)
            if not (data := mail["parts"][wanted[1]][: int(wanted[2])]):
                return b"OK"
            self.send(b"* 2 FETCH (UID %d BODY[%s]<0> " % (uid, wanted[1]))
            if wanted[1] and server.cut:
                self.send(b"{%d}\r\n" % len(data), data[: len(data) // 2])
                return b""
            self.send(b"{%d}\r\n" % len(data), data, b")\r\n")
        return b"OK"


class Server(socketserver.ThreadingTCPServer):
    """만들면 바로 켜진다. commands에는 받은 명령이 순서대로 쌓인다."""

    daemon_threads = True

    def __init__(self, mails, validity=77):
        super().__init__(("127.0.0.1", 0), Handler)
        self.mails, self.validity = mails, validity
        self.commands, self.cut, self.login = [], False, b"OK"
        threading.Thread(target=self.serve_forever, daemon=True).start()

    def handle_error(self, *_):
        """보내는 도중에 손님이 끊는 시험이 있다."""
