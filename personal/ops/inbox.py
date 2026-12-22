"""Read a bounded preview from an explicitly connected IMAP mailbox."""

import email.policy
import imaplib
import json
import re
import ssl
import sys
from email.parser import BytesParser
from email.utils import parseaddr


def checked(result):
    if result[0] != "OK":
        raise ValueError("mail request")
    return result[1]


def preview(raw):
    msg = BytesParser(policy=email.policy.default).parsebytes(raw)
    sender = parseaddr(str(msg.get("From", "")))[1]
    title = str(msg.get("Subject", "")).strip()
    body = msg.get_body(preferencelist=("plain",))
    excerpt = ""
    if body is not None and not body.is_attachment():
        try:
            excerpt = " ".join(body.get_content().split())[:430]
        except (LookupError, UnicodeError, ValueError):
            pass
    return {"sender": sender[:95], "title": title[:150], "excerpt": excerpt}


def fetch(config, client=imaplib.IMAP4_SSL):
    if not re.fullmatch(r"[A-Za-z0-9._-]{2,50}@naver[.]com", config["mail"]):
        raise ValueError("mail")
    with client(
        "imap.naver.com", 993, ssl_context=ssl.create_default_context(), timeout=13
    ) as box:
        checked(box.login(config["mail"].split("@")[0], config["password"]))
        checked(box.select("INBOX", readonly=True))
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
            rows = checked(box.uid("FETCH", uid, "(BODY.PEEK[]<0.16384>)"))
            for row in rows:
                if isinstance(row, tuple) and isinstance(row[1], bytes):
                    results.append(preview(row[1][:16384]))
                    break
        return results


if __name__ == "__main__":
    try:
        print(json.dumps(fetch(json.load(sys.stdin)), ensure_ascii=False))
    except imaplib.IMAP4.error:
        sys.exit(2)
    except (OSError, ValueError, TypeError, KeyError, EOFError):
        sys.exit(3)
