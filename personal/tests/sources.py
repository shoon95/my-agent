"""Exercise mail parsing and protocol choices without any network access."""

import imaplib
import io
import json
import runpy
import sys
import unittest
from email.message import EmailMessage
from pathlib import Path
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
import inbox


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
            def __init__(self, host, port, ssl_context, timeout):
                test.assertEqual((host, port), ("imap.naver.com", 993))
                test.assertTrue(ssl_context.check_hostname)

            def logout(self):
                raise imaplib.IMAP4.abort("already closed")

            def login(self, name, password):
                test.assertEqual(name, "test")
                return "OK", []

            def select(self, name, readonly):
                test.assertTrue(readonly)
                return "OK", []

            def uid(self, verb, *args):
                if verb == "SEARCH":
                    test.assertEqual(self.literal, profile["query"].encode())
                    test.assertEqual(args, ("CHARSET", "UTF-8", "SUBJECT"))
                    return "OK", [b"1 2 3 4 5 6 7 8 9"]
                test.assertEqual(verb, "FETCH")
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


if __name__ == "__main__":
    unittest.main()
