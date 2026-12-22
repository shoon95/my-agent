"""Exercise mail parsing and protocol choices without any network access."""

import sys
import unittest
from email.message import EmailMessage
from pathlib import Path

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

            def __enter__(self):
                return self

            def __exit__(self, *args):
                pass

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


if __name__ == "__main__":
    unittest.main()
