"""Exercise mail parsing and protocol choices. Sockets stay on this computer."""

import base64
import contextlib
import hashlib
import imaplib
import io
import json
import quopri
import re
import runpy
import signal
import sys
import tempfile
import time
import unicodedata
import unittest
from email.message import EmailMessage
from pathlib import Path
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
import inbox
import payments
import worker
from imap_server import Server, message, multipart, part


class Preview(unittest.TestCase):
    def test_search_uses_literal_and_peek_and_at_most_eight_messages(self):
        profile = {
            "mail": "test@naver.com",
            "password": "example",
            "query": "한글 제목",
        }
        message = EmailMessage()
        message["From"] = "이름 <sender@example.test>"
        message["Subject"] = "주간 회의"
        message.set_content("금요일 오전 9시\n\n회의 진행")
        message.add_attachment(
            b"attachment", maintype="application", subtype="octet-stream"
        )
        seen = []
        test = self

        class IMAP:
            tagged_commands, abort = {}, imaplib.IMAP4.abort

            def __init__(self, host, port, ssl_context, timeout):
                test.assertEqual((host, port), ("imap.naver.com", 993))
                test.assertTrue(ssl_context.check_hostname)

            def logout(self):
                raise imaplib.IMAP4.abort("already closed")

            def shutdown(self):
                pass

            def login(self, name, password):
                test.assertEqual(name, "test")
                return "OK", []

            def select(self, name, readonly):
                test.assertTrue(readonly)
                return "OK", []

            def response(self, code):
                return code, [b"77"]

            def uid(self, verb, *args):
                if verb == "SEARCH":
                    test.assertEqual(self.literal, profile["query"].encode())
                    test.assertEqual(args, ("CHARSET", "UTF-8", "SUBJECT"))
                    return "OK", [b"1 2 3 4 5 6 7 8 9"]
                test.assertEqual(verb, "FETCH")
                if "BODYSTRUCTURE" in args[1]:
                    return "OK", [None]
                test.assertIn("BODY.PEEK", args[1])
                seen.append(int(args[0]))
                return "OK", [(b"", message.as_bytes())]

        results = inbox.fetch(profile, IMAP)
        self.assertEqual(seen, list(range(9, 1, -1)))
        self.assertEqual(
            results[0],
            {
                "sender": "sender@example.test",
                "title": "주간 회의",
                "excerpt": "금요일 오전 9시 회의 진행",
            },
        )
        with self.assertRaises(ValueError):
            inbox.fetch(dict(profile, mail="elsewhere@example.test"), IMAP)

    def test_no_automatic_html_or_attachment_loading(self):
        row = inbox.preview(
            b"Subject: test\r\nContent-Type: text/html\r\n\r\n<img src='https://example.test'>"
        )
        self.assertEqual(row["excerpt"], "")

    def test_only_a_refused_login_exits_as_refused(self):
        profile = json.dumps({"mail": "test@naver.com", "password": "example"})
        error, abort = imaplib.IMAP4.error, imaplib.IMAP4.abort

        def code(greeting=None, login=None, search=None, logout=None):
            box = MagicMock()
            box.logout.side_effect = logout
            box.login.side_effect = login
            box.login.return_value = box.select.return_value = ("OK", [])
            box.uid.side_effect = search
            with (
                patch("imaplib.IMAP4_SSL", side_effect=greeting, return_value=box),
                patch("sys.stdin", io.StringIO(profile)),
                self.assertRaises(SystemExit) as end,
            ):
                runpy.run_path(inbox.__file__, run_name="__main__")
            return end.exception.code

        self.assertEqual(code(login=error(b"[AUTHENTICATIONFAILED] no")), 2)
        self.assertEqual(code(login=error(b"LOGIN failed")), 2)
        # 거절하고 바로 연결을 닫아도 거절이다.
        for closed in (abort("closed"), OSError("closed")):
            self.assertEqual(code(login=error(b"no"), logout=closed), 2)
        # 비밀번호가 틀린 것이 아니다.
        self.assertEqual(code(greeting=error("* BYE Server busy")), 3)
        for busy in (b"[UNAVAILABLE] later", b"[LIMIT] too many", b"[inuse] wait"):
            self.assertEqual(code(login=error(busy)), 3)
        self.assertEqual(code(login=abort("closed")), 3)
        self.assertEqual(code(search=error("SEARCH command error: BAD")), 3)


def base64_lines(data):
    """64자마다 줄을 바꾼다. 흔한 76자보다 줄이 많아 전체 글자도 많다."""
    return re.sub(b".{64}", rb"\g<0>\r\n", base64.b64encode(data))


def attached(name, body=b"x", encoding=b"7bit", params=b"NIL"):
    """name은 따옴표를 포함해 서버가 보내는 모양 그대로 적는다."""
    names = name if name.startswith(b"(") else b'("filename" %s)' % name
    where = b'("attachment" %s)' % names
    return part(b"text/plain", encoding, body, params, where)


def png(width, height):
    size = width.to_bytes(4, "big") + height.to_bytes(4, "big")
    head = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR" + size + b"\x08\2\0\0\0"
    return head + b"IDAT....IEND"


def jpeg(width, height):
    size = height.to_bytes(2, "big") + width.to_bytes(2, "big")
    head = b"\xff\xd8\xff\xe0\0\4\xff\xd9\xff\xc2\0\x0b\x08" + size + b"\1\1\x11\0"
    return head + b"\xff\xda....\xff\xd9"


class Attachments(unittest.TestCase):
    def serve(self, *trees):
        server = Server({900 + n: message("메일", x) for n, x in enumerate(trees)})
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return server

    def fetch(self, server, **more):
        def connect(host, port, ssl_context, timeout):
            return imaplib.IMAP4(*server.server_address, timeout)

        config = {"mail": "example@naver.com", "password": "example"}
        return inbox.fetch({**config, **more}, connect)

    def open(self, server, row, index=0, **more):
        return self.fetch(server, **{**row, "file": row["files"][index], **more})

    def test_names_and_numbers_inside_nested_parts(self):
        encoded = base64.b64encode("견적서.txt".encode("cp949"))
        encoded = b'("name" "=?ks_c_5601-1987?B?%s?=" "charset" "iso-8859-1")' % encoded
        # RFC 2231은 긴 이름을 여러 조각으로 나누고 첫 조각에만 문자 집합을 적는다.
        split = b'"filename*0*" "UTF-8\'\'%EC%9D%BC%EC%A0%95"'
        split = b'(%s "filename*1*" "%%20%%ED%%91%%9C.csv")' % split
        inline = b'("inline" ("filename" "logo.png"))'
        logo = part(b"image/png", b"base64", b"", b"NIL", inline, b'"<logo@x>"')
        quote = "합계 1,230,000원 똠".encode("cp949")
        csv = quopri.encodestring("날짜,할 일\n24일,납품=3\n".encode())
        plain = part(b"text/plain", b"8bit", b"hi")
        html = part(b"text/html", b"8bit", b"")
        tree = multipart(
            b"mixed",
            multipart(b"alternative", plain, multipart(b"related", html, logo)),
            part(b"text/plain", b"BASE64", base64_lines(quote), encoded),
            multipart(
                b"mixed",
                attached(split, csv, b"quoted-printable"),
                attached(b'"..\\\\..\\\\etc/pass\xe2\x80\xaewd.txt"'),
            ),
            attached(b"{12}\r\nmemo (1).txt"),
            attached(b'("filename*" "punycode\'\'a-b.txt")'),
        )
        server = self.serve(plain, tree)
        row, without = self.fetch(server)
        self.assertEqual(set(without), {"sender", "title", "excerpt"})
        keys = (row["uid"], row["validity"], row["at"])
        self.assertEqual(keys, ("901", "77", 1_797_897_600_000))
        names = ["견적서.txt", "일정 표.csv", "passwd.txt", "memo (1).txt", "a-b.txt"]
        wanted = [*zip(["2", "3.1", "3.2", "4", "5"], names)]
        self.assertEqual([(f["part"], f["name"]) for f in row["files"]], wanted)
        self.assertEqual({f["kind"] for f in row["files"]}, {"text"})
        long = [b"name", b"a" * 3_000 + b".txt"]
        self.assertEqual(inbox.filename(long, "name"), "a" * 2_000)
        self.assertEqual(inbox.decoded("报价".encode("gbk"), "gbk"), "报价")
        self.assertEqual(self.received(server), [])
        self.assertEqual(self.open(server, row)["text"], quote.decode("cp949"))
        self.assertEqual(self.open(server, row, 1)["text"], "날짜,할 일\n24일,납품=3\n")
        self.assertEqual(self.received(server), [b"2", b"3.1"])
        # 읽음 표시를 바꾸는 명령은 쓰지 않는다.
        self.assertNotRegex(b"\n".join(server.commands), rb"BODY\[|SELECT|STORE")

    def received(self, server):
        """내용을 받은 첨부의 번호."""
        return re.findall(rb"PEEK\[([\d.]+)\]", b"\n".join(server.commands))

    def test_only_listed_formats_within_limits_are_received(self):
        files = [
            (b"%PDF", "log", "unsupported"),
            (b"MZ", "b.txt.exe", "unsupported"),
            (b"a" * 1_100_000, "c.txt", "big"),
            (b"MZ\0\0", "d.txt", "broken"),
            (b"GIF89a", "e.jpg", "broken"),
            (png(60_000, 60_000), "f.png", "big"),
            (jpeg(65_000, 65_000), "g.jpg", "big"),
            (jpeg(4_000, 3_000), "h.jpg", None),
            (b"a" * 1_000_000, "i.txt", None),
            (b"small", "j.txt", "big"),
        ]
        # punycode는 느리고 다른 글이 되므로, 적혀 있어도 쓰지 않는다.
        charset = b'("charset" "punycode")'
        parts = [
            attached(b'"%s"' % name.encode(), base64_lines(data), b"base64", charset)
            for data, name, _ in files
        ]
        # 부호화한 글자는 1,197,000개지만 원래 글은 399KB다. 열두 번째는 목록에 없다.
        parts.append(attached(b'"k.txt"', b"=EA=B0=80" * 133_000, b"quoted-printable"))
        parts.append(attached(b'"l.txt"'))
        server = self.serve(multipart(b"mixed", *parts))
        # 구조에 적힌 크기보다 실제 내용이 큰 경우다. 줄이 짧아 앞부분만 풀면 상한 안이다.
        server.mails[900]["parts"][b"10"] = b"YWFh\r\n" * 400_000
        row = self.fetch(server)[0]
        self.assertEqual(len(row["files"]), 11)
        # base64로 늘어난 크기가 아니라 원래 크기를 보여 준다.
        self.assertAlmostEqual(row["files"][8]["size"], 1_000_000, delta=20_000)
        opened = [self.open(server, row, n) for n in range(11)]
        wanted = [*[f[2] for f in files], None]
        self.assertEqual([o.get("problem") for o in opened], wanted)
        self.assertEqual(base64.b64decode(opened[7]["image"]), jpeg(4_000, 3_000))
        self.assertEqual(opened[8], {"text": "a" * 50_000, "cut": True})
        server.mails[900]["parts"][b"11"] = b"a" * 1_100_000
        self.assertEqual(self.open(server, row, 10), {"problem": "big"})
        # 앞의 셋은 구조만 보고 거절해 내용을 받지 않는다.
        self.assertEqual(
            self.received(server), [*(b"%d" % n for n in range(4, 12)), b"11"]
        )
        # 구조의 크기가 틀려도 5MB 사진이 base64로 늘어난 만큼까지만 받는다.
        asked = re.findall(rb"\d\]<0\.(\d+)>", b"\n".join(server.commands))
        self.assertLess(max(map(int, asked)), 7_000_000)

    def test_a_whole_file_is_handed_over_undecoded_up_to_its_own_limit(self):
        # cp949 글과 5,000만 화소가 넘는 사진도 풀거나 거르지 않는다.
        files = [b"%PDF-1.7\0\xff", "합계".encode("cp949"), png(60_000, 60_000)]
        parts = [
            attached(b'"%d.%s"' % (n, kind), base64_lines(data), b"base64")
            for n, (kind, data) in enumerate(zip([b"pdf", b"txt", b"png"], files))
        ]
        server = self.serve(multipart(b"mixed", *parts, attached(b'"3.csv"', b"x,1")))
        row = self.fetch(server)[0]
        whole = [self.open(server, row, n, whole=True)["data"] for n in range(4)]
        self.assertEqual([base64.b64decode(x) for x in whole], [*files, b"x,1"])
        with patch.object(inbox, "WHOLE", 2):
            self.assertEqual(self.open(server, row, whole=True), {"problem": "big"})
        self.assertEqual(self.open(server, row), {"problem": "unsupported"})

    def test_a_long_name_keeps_its_ending(self):
        # Mac은 한글 이름을 자모로 나눠 보내 쉰 글자 남짓도 길어진다.
        name = unicodedata.normalize("NFD", "가나다라마" * 13) + ".txt"
        server = self.serve(attached(f'"{name}"'.encode(), b"first"))
        row = self.fetch(server)[0]
        listed = row["files"][0]["name"]
        self.assertEqual((len(name), len(listed), listed[-4:]), (134, 120, ".txt"))
        self.assertEqual(self.open(server, row), {"text": "first", "cut": False})

    def test_an_image_without_its_end_is_broken(self):
        for image in (png(8, 8), jpeg(8, 8)):
            sizes = [inbox.dimensions(image[:end]) for end in (None, -4, -8)]
            self.assertEqual(sizes, [(8, 8), (0, 0), (0, 0)])

    def test_a_strange_mail_costs_only_its_own_list(self):
        good = attached('"견적서.txt"'.encode())
        tiny = part(b"text/plain", b"7bit", b"a")
        ten = b"".join(attached(b'"a%d.txt"' % n)[0] for n in range(10))
        slow = b'"=?punycode?q?%s?=.txt"' % (b"ab" * 490_000)
        strange = {
            "NO": b"NO",
            "BAD": b"BAD",
            "닫히지 않은 괄호": b"(" * 5_000,
            "빠진 자리": b'("text" "plain")',
            "깊은 겹침": b"(" * 8_000 + ten + b' "mixed" NIL NIL NIL)' * 8_000,
            "느린 이름": attached(slow)[0],
            # 아래 셋은 연결을 더 쓸 수 없어 다음 메일의 목록도 받지 못한다.
            "한 줄 상한": multipart(b"mixed", *[tiny] * 20_000)[0],
            "끊김": b"",
            "답이 없음": b"STALL",
        }
        for n, (label, structure) in enumerate(strange.items()):
            with self.subTest(label), patch.object(inbox, "LIST_UNTIL", 1):
                server = self.serve(good, good)
                server.mails[901]["structure"] = structure
                started = time.monotonic()
                rows = self.fetch(server)
                self.assertLess(time.monotonic() - started, 3)
                self.assertEqual(signal.getitimer(signal.ITIMER_REAL)[0], 0)
                self.assertEqual([row["title"] for row in rows], ["메일", "메일"])
                listed = ["files" in row for row in rows]
                self.assertEqual(listed, [False, n < 6])

    def test_a_refused_list_is_not_given_to_the_next_mail(self):
        server = self.serve(*[attached(b'"a.txt"')] * 2)
        # 구조를 보낸 뒤 거절로 끝냈고, 다음 메일은 그사이 지워졌다.
        server.mails[901]["end"], server.mails[900]["structure"] = b"NO", b"OK"
        self.assertEqual(["files" in r for r in self.fetch(server)], [False] * 2)

    def test_a_changed_mailbox_never_opens_another_file(self):
        server = self.serve(attached(b'"a.txt"', b"first"))
        row = self.fetch(server)[0]
        self.assertEqual(self.open(server, row), {"text": "first", "cut": False})
        # 구조를 받은 뒤 지워지면 서버는 내용 없이 끝낸다.
        server.mails[900]["parts"][b"1"] = b""
        self.assertEqual(self.open(server, row), {"problem": "gone"})
        server.commands.clear()
        other = {900: message("다른 메일", attached(b'"a.txt"', b"second"))}
        for server.validity, server.mails in ((78, server.mails), (77, other), (77, {})):
            self.assertEqual(self.open(server, row), {"problem": "gone"})
        self.assertEqual(self.received(server), [])

    def test_a_cut_connection_and_a_refused_login(self):
        server = self.serve(attached(b'"a.txt"'))
        row, server.cut = self.fetch(server)[0], True
        error, abort = imaplib.IMAP4.error, imaplib.IMAP4.abort
        # 종료 코드가 2인 것은 Refused뿐이다. 사용자가 고칠 수 있는 것은 로그인 거절뿐이다.
        logins = {b"OK": abort, b"NO [LIMIT]": error, b"NO": inbox.Refused}
        for server.login, reason in logins.items():
            with self.assertRaises(reason):
                self.open(server, row)
        server.login, server.mails[900]["structure"] = b"OK", b"BAD"
        with self.assertRaises(error):
            self.open(server, row)


def written(to, number, *refs, more="", me="Example@naver.com"):
    """내가 보낸 메일의 머리말. number와 refs는 메일의 고유 번호다."""
    lines = [f"From: 나 <{me}>", f"To: {to}", f"Message-ID: <{number}@x>", more]
    if refs:
        # 긴 목록은 줄을 접어 보낸다.
        folded = "\r\n ".join(f"<{ref}@x>" for ref in refs)
        lines += [f"In-Reply-To: <{refs[-1]}@x>", f"References: {folded}"]
    return "".join(line + "\r\n" for line in lines if line).encode()


def answered(number, *refs, by="kim@example.com", more=""):
    return written("example@naver.com", number, *refs, me=by, more=more)


class Unanswered(unittest.TestCase):
    """12월 22일 0시 전에 보낸 것 가운데 답을 보지 못한 메일을 찾는다."""

    ASK = {"since": 1_797_001_200_000, "until": 1_797_865_200_000, "done": []}
    # 약속을 찾을 메일은 묻지 않는다.
    ASK |= {"after": 9e15, "read": []}
    SENT = b'(\\HasNoChildren \\Sent) "/" "&vPSwuNO4ycDVaA-"'

    def serve(self, sent, inbox=()):
        """sent와 inbox는 (날, 제목, 머리말, 본문)이고, 본문은 없어도 된다. 번호는 1부터다."""
        plain = part(b"text/plain", b"8bit", b"hi")

        def folder(rows):
            dates = [b"%02d-Dec-2026 10:00:00 +0900" % at for at, *_ in rows]
            mails = [message(x[1], plain, d, *x[2:]) for x, d in zip(rows, dates)]
            return dict(enumerate(mails, 1))

        server = Server(folder(inbox))
        server.sent = folder(sent)
        server.folders.append(self.SENT)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return server

    def fetch(self, server, **more):
        """(받은 메일의 제목, 보낸 메일)"""
        rows = Attachments.fetch(self, server, **{"sent": self.ASK, **more})
        sent = [row for row in rows if "to" in row]
        return [row["title"] for row in rows if "to" not in row], sent

    def titles(self, server, **more):
        return [row["title"] for row in self.fetch(server, **more)[1]]

    def test_only_mail_to_a_few_people_within_the_days_is_listed(self):
        kim, many = "김 <Kim@example.com>", ", ".join(f"p{n}@x.test" for n in range(4))
        rows = [
            (10, "너무 오래됨", written(kim, "old")),
            (15, "견적 문의", written(kim, "a")),
            (16, "셋에게", written(f"{kim}, lee@x.test", "b", more="Cc: park@x.test")),
            (17, "나에게", written("example@naver.com", "c")),
            (17, "다른 주소의 나에게", written("Me@x.test", "d", me="me@x.test")),
            (17, "넷에게", written(many, "e")),
            (17, "넷에게 참조", written(kim, "f", more="Cc: " + many[:-12])),
            (17, "자동 발송", written(kim, "g", more="Auto-Submitted: auto-replied")),
            (17, "사람이 보냄", written(kim, "h", more="Auto-Submitted: no")),
            (17, "답을 받지 않는 곳", written("Do-Not-Reply@x.test", "i")),
            (17, "답을 받지 않는 곳", written("shop.noreply@x.test", "j")),
            (17, "번호가 없음", b"To: kim@example.com\r\n"),
            (17, "이미 살핌", written(kim, "k")),
            (22, "아직 이름", written(kim, "l")),
            (17, "숨은참조 셋", written(kim, "m", more="Bcc: " + many[:-12])),
            (17, "숨은참조로만", written("example@naver.com", "n", more="Bcc: " + kim)),
            (17, "숨은 자동 주소", written(kim, "o", more="Bcc: no-reply@x.test")),
            (16, "보낸 편지함에 두 번", written(kim, "a")),
            (18, "숨은참조 하나", written(kim, "p", more="Bcc: lee@x.test")),
        ]
        server = self.serve(rows)
        done = [hashlib.sha256(b"<k@x>").hexdigest()]
        inbox_titles, sent = self.fetch(server, sent={**self.ASK, "done": done})
        self.assertEqual(inbox_titles, [])
        self.assertEqual(
            [row["title"] for row in sent],
            ["견적 문의", "셋에게", "사람이 보냄", "숨은참조 하나"],
        )
        self.assertNotIn("lee@x.test", json.dumps(sent[-1]))
        self.assertEqual(
            sent[0],
            {
                "id": hashlib.sha256(b"<a@x>").hexdigest(),
                "to": "kim@example.com",
                "title": "견적 문의",
                "excerpt": "확인 부탁드립니다.",
                "thread": hashlib.sha256(b"<a@x>").hexdigest(),
                "at": 1_797_296_400_000,
            },
        )
        # 읽음 표시를 바꾸는 명령은 쓰지 않고, 고른 메일의 본문만 받는다.
        commands = b"\n".join(server.commands)
        self.assertNotRegex(commands, rb"BODY\[|SELECT|STORE")
        self.assertEqual(re.findall(rb"FETCH (\S+) \(BODY", commands)[-2:], [b"9", b"19"])
        self.assertEqual(commands.count(b"<0.16384>"), 4)
        # 묻지 않은 확인은 보낸 편지함을 열지 않는다.
        server.commands.clear()
        self.assertEqual(self.titles(server, sent=None), [])
        self.assertNotIn(b"LIST", b"\n".join(server.commands))

    def test_an_answer_is_found_by_its_links_and_my_own_mail_is_not_one(self):
        kim = "kim@example.com"
        away = "Auto-Submitted: auto-replied"
        sent = [(15, "문의", written(kim, "s", "first"))]
        cases = {
            "답장": (16, answered("r", "s")),
            "사이에 낀 메일에 단 답": (16, answered("r", "s", "between")),
            "같은 대화에 나중에 온 메일": (16, answered("r", "first")),
            "내가 답한 그 메일": (14, answered("first")),
            "내 메일보다 먼저 온 메일": (14, answered("r", "first")),
            "제목만 같은 메일": (16, answered("r", "other")),
            "부재중 자동 답장": (16, answered("r", "s", more=away)),
            "내가 나에게도 보낸 것": (16, answered("r", "s", by="example@naver.com")),
        }
        for n, (label, (at, head)) in enumerate(cases.items()):
            with self.subTest(label):
                server = self.serve(sent, [(at, "Re: 문의", head)])
                self.assertEqual(self.titles(server), ["문의"] * (n > 2))

    def test_writing_again_starts_the_count_over(self):
        kim = "kim@example.com"
        first = (15, "문의", written(kim, "s", "first"))
        for refs in (("first", "s"), ("first",)):
            again = written(kim, "t", *refs)
            recent = self.serve([first, (22, "다시 문의", again)])
            self.assertEqual(self.titles(recent), [])
            server = self.serve([first, (17, "다시 문의", again)])
            self.assertEqual(self.titles(server), ["다시 문의"])
            # 앞서 보낸 메일에 단 답도, 다시 쓴 뒤에 왔으면 답이다.
            late = self.serve(
                [first, (17, "다시 문의", again)], [(18, "Re", answered("r", "s"))]
            )
            self.assertEqual(self.titles(late), ["다시 문의"] * (len(refs) < 2))

    def test_mail_already_told_is_reported_once_it_is_answered(self):
        kim = "kim@example.com"
        sent = [
            (15, "답이 옴", written(kim, "a")),
            (15, "답이 없음", written(kim, "b")),
            (15, "같은 대화에 답이 옴", written(kim, "c", "first")),
            (15, "같은 대화에 다시 씀", written(kim, "d")),
            (17, "다시 씀", written(kim, "e", "d")),
            (15, "내가 답한 그 메일", written(kim, "f", "theirs")),
            (15, "묻지 않은 메일에 답이 옴", written(kim, "g")),
        ]
        came = [
            (16, "Re", answered("r1", "a")),
            (16, "Re", answered("r2", "first")),
            (14, "먼저 온 메일", answered("theirs")),
            (16, "Re", answered("r3", "g")),
            # 처음 보낸 메일은 살피는 날보다 오래됐어도, 답은 새로 온 것에서 보인다.
            (16, "Re", answered("r4", "old")),
            (16, "Re", answered("r5", "b", more="Auto-Submitted: auto-replied")),
        ]
        server = self.serve(sent, came)
        done = [inbox.digest(f"<{n}@x>") for n in ("a", "b", "c", "d", "f", "old")]
        seen = lambda **ask: [
            row["answered"]
            for row in Attachments.fetch(self, server, sent={**self.ASK, **ask})
            if "answered" in row
        ]
        told = [inbox.digest(f"<{n}@x>") for n in ("a", "c", "d", "old")]
        self.assertEqual(seen(done=done), [sorted(told)])
        commands = server.commands[:]
        server.commands.clear()
        # 새로 살필 메일도, 알릴 답도 없으면 아무것도 주지 않는다. 답을 찾으려고 메일을 더 읽지도 않는다.
        self.assertEqual(seen(done=[inbox.digest("<b@x>")]), [])
        reads = lambda given: [c for c in given if b"SEARCH" in c or b"FIELDS" in c]
        self.assertEqual(len(reads(commands)), len(reads(server.commands)))

    def test_a_listed_mail_older_than_the_search_is_answered_by_its_thread(self):
        kim = "kim@example.com"
        day = lambda at: 1_797_296_400_000 + (at - 15) * 86_400_000
        old, first = inbox.digest("<old@x>"), inbox.digest("<first@x>")
        row = lambda at: {"id": old, "thread": first, "at": at}
        # 12월 5일에 보낸 메일은 살피는 날보다 앞서 여기서 읽지 않는다.
        cases = [
            ("대화의 첫 메일에 온 답", [], [(16, "Re", answered("r", "first"))], 5, True),
            ("대화에 다시 씀", [(16, "Re", written(kim, "n", "first"))], [], 5, True),
            ("보내기 전에 온 메일", [], [(16, "Re", answered("r", "first"))], 17, False),
            ("다른 대화의 답", [], [(16, "Re", answered("r", "other"))], 5, False),
        ]
        for label, sent, came, at, found in cases:
            with self.subTest(label):
                ask = {**self.ASK, "done": [old], "told": [row(day(at))]}
                rows = Attachments.fetch(self, self.serve(sent, came), sent=ask)
                seen = [x["answered"] for x in rows if "answered" in x]
                self.assertEqual(seen, [[old]] * found)
        reply = [(16, "다시 문의", written(kim, "s", "first", "between"))]
        self.assertEqual(self.fetch(self.serve(reply))[1][0]["thread"], first)

    def test_mail_to_two_people_says_so(self):
        kim, copied = "kim@example.com", "Cc: lee@x.test, park@x.test"
        rows = [
            (15, "둘에게", written(f"{kim}, lee@x.test", "a")),
            (15, "참조", written(kim, "b", more=copied)),
        ]
        found = self.fetch(self.serve(rows))[1]
        self.assertEqual([row["to"] for row in found], [kim + " 외 1명", kim + " 외 2명"])

    def test_the_oldest_ten_come_first(self):
        kim = "kim@example.com"
        rows = [(20 - n // 3, f"{n}", written(kim, n)) for n in range(15)]
        oldest = "12 13 14 9 10 11 6 7 8 3".split()
        self.assertEqual(self.titles(self.serve(rows)), oldest)

    def test_the_folder_is_found_by_its_mark_and_opened_by_its_own_name(self):
        rows = [(15, "문의", written("kim@example.com", "s"))]
        server = self.serve(rows)
        for folder in (
            rb'(\sent) NIL Sent',
            rb'(\HasChildren \Sent) "/" "\"a\" \\ b"',
            b'(\\Sent) "/" {4}\r\nSent',
        ):
            server.folders[1:] = [b'(\\Drafts) "/" "Sent Messages"', folder]
            with self.subTest(folder):
                self.assertEqual(self.titles(server), ["문의"])
        # 이름이 그럴듯해도 표시가 없으면 열지 않는다.
        server.folders[1:] = [b'(\\HasNoChildren) "/" "Sent"']
        server.commands.clear()
        self.assertEqual(self.titles(server), [])
        self.assertNotRegex(b"\n".join(server.commands), rb'EXAMINE "|SINCE')

    def mine(self, server, **more):
        """약속을 찾을 메일. 답을 기다리는 메일은 모두 이미 살폈다."""
        ask = {**self.ASK, "until": 0, "after": 1_797_210_000_001, **more}
        return self.fetch(server, sent=ask)[1]

    def test_new_mail_of_mine_comes_with_what_i_wrote_answered_or_not(self):
        kim, many = "kim@example.com", ", ".join(f"p{n}@x.test" for n in range(5))
        rows = [
            (14, "이미 읽음", written(kim, "old")),
            (15, "견적", written(kim, "a", "first", "q"), "내일까지\n보낼게요."),
            (16, "여럿에게", written(many, "b", more="Bcc: hidden@x.test")),
            (17, "보낸 편지함에 두 번", written(many, "b")),
            (17, "나에게", written("example@naver.com", "c")),
            (17, "자동 발송", written(kim, "d", more="Auto-Submitted: auto-replied")),
            (17, "답을 받지 않는 곳", written("no-reply@x.test", "e")),
            (17, "번호가 없음", b"To: kim@example.com\r\n"),
        ]
        server = self.serve(rows, [(16, "Re: 견적", answered("r", "a"))])
        found = self.mine(server)
        self.assertEqual([row["title"] for row in found], ["견적", "여럿에게"])
        self.assertEqual(
            found[0],
            {
                "mail": inbox.digest("<a@x>"),
                "thread": inbox.digest("<first@x>"),
                "to": kim,
                "title": "견적",
                "text": "내일까지\n보낼게요.",
                "at": 1_797_296_400_000,
            },
        )
        # 숨은참조로 받는 사람은 세지도 적지도 않는다.
        self.assertEqual(found[1]["to"], "p0@x.test 외 4명")
        self.assertEqual(found[1]["thread"], inbox.digest("<b@x>"))
        # 하루에 스무 통까지, 오래된 것부터 읽는다. 이미 읽은 것만 빼므로 같은 때에 보낸 것이 남지 않는다.
        rows = [(15 + n // 11, f"{n}", written(kim, n)) for n in range(23)]
        found = self.mine(self.serve(rows))
        self.assertEqual([row["title"] for row in found], [f"{n}" for n in range(20)])
        last = {"after": found[-1]["at"], "read": [row["mail"] for row in found[-9:]]}
        left = self.mine(self.serve(rows), **last)
        self.assertEqual([row["title"] for row in left], ["20", "21", "22"])

    def test_what_others_wrote_is_cut_from_my_mail(self):
        theirs = "내일까지 계약서 보내 드릴게요."
        quoted = f"> {theirs}\n>> {theirs}"
        for line in (
            "-----Original Message-----",
            "---------- Forwarded message ---------",
            "----- 원본 메일 -----",
            "----- 전달된 메일 -----",
            "보낸 사람: 김 <kim@example.com>",
            "보낸사람 : 김",
            "From: Kim <kim@example.com>",
            "2026년 12월 14일 (월) 오전 9:00, 김 <kim@example.com>님이 작성:",
            "On Mon, Dec 14, 2026 at 9:00 AM Kim <kim@example.com> wrote:",
            "2026-12-14 09:00, 김 쓴 글:",
            "-- ",
        ):
            with self.subTest(line):
                body = f"확인할게요.\n\n{line}\n{theirs}"
                head = written("kim@example.com", "a")
                [row] = self.mine(self.serve([(15, "Re", head, body)]))
                self.assertEqual(row["text"], "확인할게요.")
        body = f"네.\n{quoted}\n  > {theirs}\n아래에 쓸게요.\n" + "가" * 2000
        [row] = self.mine(self.serve([(15, "Re", head, body)]))
        self.assertTrue(row["text"].startswith("네.\n아래에 쓸게요.\n가"))
        self.assertEqual(len(row["text"]), 1500)

    def test_trouble_here_never_costs_the_received_mail(self):
        rows = [(15, "하나", written("kim@example.com", "s"))]
        rows += [(16, "둘", written("kim@example.com", "t"))]
        server = self.serve(rows, [(16, "받은 메일", answered("r", "x"))])
        self.assertEqual(self.fetch(server)[0], ["받은 메일"])
        with patch.object(inbox, "SENT_UNTIL", 0):
            self.assertEqual(self.fetch(server), (["받은 메일"], []))
        fetch = b"UID FETCH %s (INTERNALDATE BODY."
        wire = [b"LIST", b"UID SEARCH SINCE", fetch % b"1", b'EXAMINE "', fetch % b"1,2"]
        for start in [*wire, b"UID FETCH 2 (BODY"]:
            for status in (b"NO", b"BAD", b"", b"STALL"):
                with self.subTest(start + b" " + status):
                    server.broken = {start: status}
                    started = time.monotonic()
                    with patch.object(inbox, "SENT_UNTIL", 1):
                        received, sent = self.fetch(server)
                    self.assertLess(time.monotonic() - started, 3)
                    self.assertEqual(signal.getitimer(signal.ITIMER_REAL)[0], 0)
                    self.assertEqual(received, ["받은 메일"])
                    # 답이 왔는지 끝까지 본 뒤에 끊기면 그때까지 읽은 것은 남는다.
                    found = ["하나"] if start.startswith(b"UID FETCH 2") else []
                    self.assertEqual([row["title"] for row in sent], found)
        # 끝인사에 답하지 않아도 이미 읽은 것은 모두 준다.
        server.broken = {b"LOGOUT": b"STALL"}
        started = time.monotonic()
        with patch.object(inbox, "GOODBYE", 1):
            received, sent = self.fetch(server)
        self.assertLess(time.monotonic() - started, 3)
        self.assertEqual((received, len(sent)), (["받은 메일"], 2))


class ChatWithFile(unittest.TestCase):
    def answer(self, choice, found, files=({"id": "f1", "name": "a.txt"},)):
        """가짜 모델로 개인 대화를 한 번 돌린다. 답, 모델 입력, 서버에 한 요청을 준다."""
        turns, posts = [], []

        class Session(contextlib.nullcontext):
            def __init__(self, folder):
                super().__init__(self)

            def summarize(self, items, model, instructions, schema):
                images = [Path(i["path"]) for i in items if i["type"] == "localImage"]
                images = [(path.name, path.read_bytes()) for path in images]
                text = items[0]["text"]
                turns.append((text, schema["properties"], images, instructions))
                reply = {"answer": f"답 {len(turns)}", "suggestions": []}
                if "file" in schema["properties"]:
                    reply["file"] = choice
                return json.dumps(reply) if choice else reply["answer"]

        def post(path, body, limit=0):
            posts.append((path, body.get("file")))
            if path != "mailfile":
                return {}
            # 5MB 사진은 base64로 6.7MB다.
            self.assertGreater(limit, 6_700_000)
            return dict(found)

        updates = [{"kind": "mail", **({"files": files} if files else {})}]
        job = {"kind": "chat", "request": "첨부 알려줘"}
        job["context"] = {"assistant": {"updates": updates}}
        with (
            patch.object(worker.meeting, "Session", Session),
            patch.object(worker, "post", post),
        ):
            return worker.analyze(job, {"id": "j", "lease": "l"}, [""]), turns, posts

    def test_one_chosen_file_is_opened_once_and_removed(self):
        folders = Path(tempfile.gettempdir())
        before = set(folders.glob("agent-chat-*"))
        found = {"name": "a.txt", "text": "합계", "cut": False}
        reply, turns, posts = self.answer("f1", found)
        self.assertEqual(reply["answer"], "답 2")
        self.assertEqual(posts, [("progress", None), ("mailfile", "f1")])
        self.assertEqual(["합계" in turn[0] for turn in turns], [False, True])
        # 내용을 읽은 다음에는 다른 첨부를 더 고를 수 없다.
        self.assertEqual(turns[0][1]["file"]["enum"], ["none", "f1"])
        self.assertNotIn("file", turns[1][1])
        self.assertIn(worker.OPENED, turns[1][3])
        image = base64.b64encode(png(8, 8)).decode()
        _, turns, _ = self.answer("f1", {"name": "../../x.png", "image": image})
        self.assertEqual(turns[1][2], [("attachment.png", png(8, 8))])
        self.assertEqual(set(folders.glob("agent-chat-*")), before)

    def test_nothing_is_opened_without_a_listed_choice(self):
        for choice in ("none", "f2", None):  # None이면 모델이 정해진 형식 없이 글로만 답한다.
            reply, turns, posts = self.answer(choice, {})
            self.assertEqual(("답 1" in str(reply), len(turns), posts), (True, 1, []))
        self.assertNotIn("file", self.answer("f1", {}, ())[1][0][1])
        reply, turns, _ = self.answer("f1", {"error": "읽지 못하는 형식이에요."})
        self.assertEqual((reply["answer"], len(turns)), ("읽지 못하는 형식이에요.", 1))


class RequestOnly(unittest.TestCase):
    """답장 초안과 이동 시간 어림에는 맡긴 글만 넘긴다."""

    def test_only_the_request_reaches_a_model_without_tools(self):
        self.check("reply", "reply")
        self.check("travel", "minutes")

    def check(self, kind, field):
        turns = []

        class Session(contextlib.nullcontext):
            # 웹 찾기를 켜는 research를 받지 않는다.
            def __init__(self, folder):
                super().__init__(self)

            def summarize(self, *given):
                turns.append(given)
                return '{"reply": "보내 드립니다."}'

        updates = [{"kind": "mail", "files": [{"id": "f1", "name": "a.txt"}]}]
        job = {"kind": kind, "request": "네 가지 자료", "instructions": "지시문"}
        job["context"] = {"assistant": {"updates": updates}}
        with (
            patch.object(worker.meeting, "Session", Session),
            patch.object(worker, "post", MagicMock(side_effect=AssertionError)),
        ):
            answer = worker.analyze(job, {"id": "j", "lease": "l"}, [""])
        self.assertEqual(answer, '{"reply": "보내 드립니다."}')
        [(items, model, instructions, schema)] = turns
        self.assertEqual(items, [{"type": "text", "text": "네 가지 자료"}])
        self.assertEqual((model, instructions), (worker.meeting.MODEL, "지시문"))
        self.assertEqual(list(schema["properties"]), [field])


class Payments(unittest.TestCase):
    """결제 메일에서 보낸 곳, 금액, 날짜만 읽는다."""

    ASK = {"since": 1_790_000_000_000, "read": {}}
    PAID = "주문번호 20261203-77881\n신한카드 1234-56**-****-9876\n승인번호 30012345\n"
    PAID += "합계 9,000원\n부가세 900원\n총 결제금액 9,900원"

    def read(self, subject, body, sender="A <a@a.com>", kind="plain"):
        mail = EmailMessage()
        mail["From"], mail["Subject"] = sender, subject
        mail["Date"] = "Thu, 03 Dec 2026 09:00:00 +0900"
        mail.set_content(body, subtype=kind)
        raw = mail.as_bytes()
        return payments.wanted(raw) and payments.payment(raw, 1_797_000_000_000)

    def test_the_amount_paid_is_picked_and_other_mail_is_left_out(self):
        for subject, body, want in (
            ("결제 영수증", self.PAID, (990000, "KRW", "paid")),
            ("결제 안내", "정가 13,900원\n할인 3,900원\n결제금액 1만원", None),
            ("결제 영수증", "합계 ￦4,900\n요금 ￦5,900", (490000, "KRW", "paid")),
            ("구독 영수증", "합계 ￦49\n다음 정기 결제 금액 ￦9", (4900, "KRW", "regular")),
            ("결제 완료", "결제금액(VAT 포함) 24,200원", (2420000, "KRW", "paid")),
            ("결제 완료", "5,000원 6,000원", None),
            ("Receipt", "Subtotal $9.08\nTax $0.91\nTotal $9.99", (999, "USD", "paid")),
            ("Receipt", "Discount $1, USD 5, renews on Jan 3", (500, "USD", "regular")),
            ("환불 완료", "환불금액 9,900원", (990000, "KRW", "ended")),
            ("구독이 해지되었어요", "안녕히 가세요", (0, "", "ended")),
            ("(광고) 구독 할인", "결제금액 100원", None),
            ("결제에 실패했어요", "결제금액 9,900원", None),
            ("결제 예정 안내", "결제금액 9,900원", None),
            ("결제하신 상품 배송", "결제금액 9,900원", None),
            ("구독을 시작해 보세요", "월 9,900원", None),
            ("회의 자료", "결제금액 9,900원", None),
            # 내지 않은 것이 본문에만 적혀 있다.
            ("구독 결제 안내", "결제 실패. 결제 금액 9,900원", None),
            ("구독 결제 안내", "결제가 정상 처리되지 않았어요. 결제 금액 9,900원", None),
            ("구독 결제 안내", "미납 상태예요. 결제 금액 9,900원", None),
            ("구독 결제 안내", "결제될 예정이에요. 결제 금액 9,900원", None),
            ("구독 결제 안내", "다음 결제 금액 9,900원", None),
            ("Your payment", "We could not process your card. Total $9", None),
            ("Your payment", "Payment declined. Total $9", None),
            ("구독 결제", "결제 금액 9,900원. 결제 실패 시 멈춰요", (990000, "KRW", "regular")),
            ("구독 결제", "결제 금액 1,000원. 다음결제 예정일 5일", (100000, "KRW", "regular")),
            ("구독 결제", "결제 금액 9원. 다음 자동 결제 예정", (900, "KRW", "regular")),
            ("구독 결제", "결제 금액 9원. 결제 후 환불되지 않았어요", (900, "KRW", "regular")),
            ("구독 결제", "결제 금액 9원. 결제하지 않았다면 알려 주세요", (900, "KRW", "regular")),
            ("구독 결제", "결제 금액 9원. 결제하지 않았으면 문의", (900, "KRW", "regular")),
            ("구독 결제", "결제 금액 9원. 승인하지 않았을 경우", (900, "KRW", "regular")),
            ("결제 안내", "결제 실패. 결제 금액 9,900원. 승인번호 없음", None),
            ("결제 안내", "결제 실패. 영수증 없음. 결제 금액 9,900원", None),
            ("결제 영수증", "지난 결제 실패. 결제 금액 9원", (900, "KRW", "paid")),
            ("결제 안내", "지난 결제 실패. 합계 9원 승인번호: 12", (900, "KRW", "paid")),
            ("Payment", "Payment failed, not paid. Total $9", None),
            ("Your payment", "Not paid. Total $9", None),
            ("Your payment", "This has not been paid yet. Total $9", None),
            ("Invoice", "Status: Unpaid. Total $9.00. Amount paid: $0.00", None),
            ("Invoice", "Status: Unpaid. Total $9.00. Total paid: $0.00", None),
            ("Invoice", "It has been paid. Total $9. Upcoming invoice: May", (900, "USD", "paid")),
            ("Invoice", "Status: Paid. Total $9. Upcoming invoice: May", (900, "USD", "paid")),
            ("Invoice", "You paid US$0.50. Upcoming invoice: May", (50, "USD", "paid")),
            ("Invoice", "You paid EUR 9.00. Upcoming invoice: May", (900, "EUR", "paid")),
            ("Invoice", "$10.00 was paid. Upcoming invoice: May", (1000, "USD", "paid")),
            ("Invoice", "Status: Unpaid. Total $9.00. You paid $0.00", None),
            ("Invoice", "Status: Unpaid. Total $9.00. $0.00 was paid", None),
            ("Invoice", "Status: Unpaid. Total $9.00. 0.00 USD has been paid", None),
            ("Invoice", "Status: Unpaid. Total $9.00. You paid GBP 0.00", None),
            ("Invoice", "Total $9.00. You paid: 0.00", None),
            ("Invoice", "Total $9.00. 0.00 was paid", None),
            ("Invoice", "Total $0.50. You paid 0.50", (50, "USD", "paid")),
            ("Invoice", "Total $10.00. 10.00 was paid", (1000, "USD", "paid")),
            ("Invoice", "Total $9.00. Unpaid: May. A0 was paid", (900, "USD", "paid")),
            ("Invoice", "Total $9.00. You paid: US$0.00", None),
            ("Your payment", "We couldn't charge $9.99. If you paid already, relax", None),
            ("구독 결제 안내", "결제 승인이 되지 않았습니다. 결제 금액 9,900원", None),
            ("구독 결제 안내", "결제 처리를 하지 못했어요. 결제 금액 9,900원", None),
            ("결제 안내", "결제 실패 뒤 결제 완료. 합계 9,900원", (990000, "KRW", "paid")),
        ):
            with self.subTest(subject + " " + body):
                row = self.read(subject, body)
                got = row and (row["amount"], row["currency"], row["kind"])
                self.assertEqual(got or None, want)

    def test_only_a_short_name_a_domain_and_the_day_come_out(self):
        page = "<style>결제금액 9,900원</style><p>합계</p><b>4,900</b>원<!-- 1,000원 -->"
        name = "\u202e넷플릭 <b>\t[링크](http://x.test) " + "가 " * 30
        row = self.read("결제 영수증", page, f'"{name}" <a@mail.shop.co.kr>', "html")
        self.assertEqual((row["amount"], row["domain"]), (490000, "shop.co.kr"))
        self.assertRegex(row["name"], r"^넷플릭 b 링크 \(http x.test\)( 가)+$")
        self.assertEqual((len(row["name"]), row["at"]), (30, 1_796_256_000_000))
        self.assertIsNone(self.read("결제 영수증", self.PAID, "x"))
        started = time.monotonic()
        for body in ("₩" + "1" * 60_000, "₩1" + ",111" * 15_000, "할인" * 30_000):
            self.read("결제 영수증", body + "9,900원")
        self.assertLess(time.monotonic() - started, 2)

    def serve(self, *subjects):
        plain = part(b"text/plain", b"8bit", b"hi")
        shop = b"From: Shop <a@shop.com>\r\n"
        mails = [message(x, plain, sender=shop, body=self.PAID) for x in subjects]
        server = Server(dict(enumerate(mails, 1)))
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return server

    def paid(self, server, **read):
        rows = Attachments.fetch(self, server, paid={**self.ASK, "read": read})
        # 받은 메일은 언제나 모두 온다.
        self.assertEqual(sum("title" in row for row in rows), len(server.mails))
        return next((row for row in rows if "paid" in row), None)

    def test_new_mail_is_read_first_then_older_mail_a_little_each_day(self):
        server = self.serve("결제 1", "소식", "결제 2", "결제 3", "결제 4")
        with patch.object(inbox, "MAX_PAID", 2):
            first = self.paid(server)
            paid = first.pop("paid")
            self.assertEqual(first, {"validity": "77", "low": 4, "high": 5})
            self.assertEqual({row["amount"] for row in paid}, {990000})
            self.assertNotRegex(json.dumps(paid), "9876|30012345|77881|\\\\u")
            server.mails[6] = server.mails[5]
            second = self.paid(server, **first)
            self.assertEqual((second["low"], second["high"]), (2, 6))
        third = self.paid(server, validity="77", low=2, high=6)
        self.assertEqual((len(third["paid"]), third["low"]), (1, 1))
        # 메일함의 번호가 바뀌었으면 처음부터 다시 읽는다.
        self.assertEqual(len(self.paid(server, validity="1", low=1, high=9)["paid"]), 5)

    def test_trouble_costs_only_what_was_not_read_yet(self):
        server = self.serve("결제 1", "결제 2", "결제 3")
        server.mails[2]["parts"][b""] = b"Date: x\r\n" + server.mails[2]["parts"][b""]
        self.assertEqual(len(self.paid(server)["paid"]), 2)
        with patch.dict(self.ASK, since=1_797_900_000_000):
            self.assertEqual(self.paid(server)["paid"], [])
        started = time.monotonic()
        for status in (b"NO", b"", b"STALL"):
            with self.subTest(status), patch.object(inbox, "PAID_UNTIL", 1):
                server.broken = {b"UID FETCH 1 (INTERNALDATE BODY.": status}
                found = self.paid(server)
                self.assertEqual((len(found["paid"]), found["low"]), (1, 2))
        self.assertLess(time.monotonic() - started, 5)
        server.broken = {b"UID SEARCH SINCE": b"NO"}
        self.assertIsNone(self.paid(server))


if __name__ == "__main__":
    unittest.main()
