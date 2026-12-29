/**
 * 팀 컴퓨터 안에서 도는 파이썬(표준 라이브러리만). 한 봇의 크롬 쿠키와, 같은 주인의 봇들이 함께 쓰는
 * 로그인 파일을 맞춘다. 쿠키 값은 컴퓨터 밖으로 나오지 않고, 출력은 개수뿐이다.
 *
 * `merge`는 세 갈래로 합친다: 지난번에 맞춘 뒤(seen) 이 브라우저만 바뀌었으면 파일에 쓰고, 파일만
 * 바뀌었으면 브라우저에 쓴다. 둘 다 바뀌었으면 그 사이트에 HttpOnly 쿠키가 더 많은 쪽, 곧 로그인된
 * 쪽을 남긴다. 다만 로그아웃은 갱신을 이긴다: 다른 봇이 로그아웃해 파일에서 사라진 쿠키와, 이 브라우저가
 * 만료 전에 지운 쿠키는 되살리지 않는다.
 */
export const SHARED_SIGN_INS_SCRIPT = String.raw`
import base64, fcntl, glob, hashlib, json, os, re, socket, struct, sys, time, urllib.request, zlib

NO_BROWSER = 3
SECOND_LEVEL = {"co", "com", "net", "org", "or", "go", "ac", "ne", "re", "pe", "gov", "edu"}
MONEY_WORDS = re.compile(r"bank|pay|card|securities|invest|insur|capital|coin|wallet")
MONEY_SITES = {
    "kbstar.com", "kbsec.com", "shinhan.com", "kebhana.com", "hanafn.com", "ibk.co.kr", "nonghyup.com",
    "kfcc.co.kr", "cu.co.kr", "toss.im", "kiwoom.com", "miraeasset.com", "samsungpop.com", "nhqv.com",
    "upbit.com", "bithumb.com", "korbit.co.kr", "binance.com", "kraken.com", "stripe.com", "wise.com",
    "revolut.com", "venmo.com", "chase.com", "wellsfargo.com", "citi.com", "hsbc.com", "visa.com",
    "truefriend.com", "daishin.com", "hanaw.com", "myasset.com", "imeritz.com", "sks.co.kr", "gopax.co.kr",
    "standardchartered.co.kr", "hometax.go.kr", "americanexpress.com", "schwab.com", "fidelity.com", "robinhood.com",
}


def site_of(domain):
    labels = domain.lstrip(".").lower().split(".")
    short = len(labels) > 2 and len(labels[-1]) == 2 and labels[-2] in SECOND_LEVEL
    return ".".join(labels[-3 if short else -2:])


def about_money(domain):
    return bool(MONEY_WORDS.search(domain.lower())) or site_of(domain) in MONEY_SITES


def key_of(cookie):
    return json.dumps([cookie["name"], cookie["domain"], cookie["path"], cookie.get("partitionKey")], sort_keys=True)


def alive(cookie, now):
    return cookie.get("expires", -1) < 0 or cookie["expires"] > now


def digest(cookie):
    if cookie is None:
        return None
    expires = cookie.get("expires", -1)
    return hashlib.sha256(json.dumps([cookie["value"], int(expires)]).encode()).hexdigest()


def value_digest(cookie):
    return digest({"value": cookie["value"]})


def merge(state, profile, instance, cookies, now, private=(), restricted=(), barred=()):
    """Returns the cookies to set and to delete in this browser; updates the shared state."""
    # What left the file by a limit or by expiring. Anything else missing from it was signed out of.
    jar, dropped = state.setdefault("cookies", {}), state.setdefault("dropped", {})
    for key, cookie in list(jar.items()):
        if site_of(cookie["domain"]) in restricted or not alive(cookie, now):
            dropped[key] = value_digest(jar.pop(key))
    own = state.setdefault("profiles", {}).setdefault(profile, {})
    held = {site_of(cookie["domain"]) for cookie in cookies}
    # A login its owner kept to one bot stays there until that browser is signed out of the site: had
    # cookies of it and lost them. A site typed into but without cookies yet is still being signed in to.
    had = {**own.get("private", {}), **{site: False for site in private}}
    own["private"] = {site: site in held for site, before in had.items() if site in held or not before}
    here = {key_of(c): c for c in cookies
            if alive(c, now) and not c.get("partitionKeyOpaque") and not about_money(c["domain"])}
    seen = own.get("seen", {})
    restarted = own.get("instance") != instance
    # Nothing left of what was here: a new or reset profile, not a sign-out from everything.
    if restarted and not any(key in here for key in seen):
        seen = {}
    strength = {}
    for side, side_cookies in (("here", here), ("jar", jar)):
        for cookie in side_cookies.values():
            if cookie.get("httpOnly"):
                site = site_of(cookie["domain"])
                strength[side, site] = strength.get((side, site), 0) + 1
    set_here, delete_here, agreed = [], [], {}
    # What this bot shared of a login since kept from it; beside a login of its own, only those very cookies.
    passed = {key: value for key, value in own.get("shared", {}).items() if site_of(json.loads(key)[1]) in held}
    recalled = {site_of(json.loads(key)[1]) for key in passed} & set(barred)
    delete_here += [cookie for key, cookie in here.items() if site_of(cookie["domain"]) in recalled
                    and (site_of(cookie["domain"]) not in own["private"] or passed.get(key) == value_digest(cookie))]
    for key in sorted(set(here) | set(jar) | set(seen)):
        mine, shared, base = here.get(key), jar.get(key), seen.get(key)
        base, lasts = base or (None, -1)
        cookie = mine or shared
        if cookie is None:
            continue
        site = site_of(cookie["domain"])
        if site in own["private"] or site in restricted:
            continue
        i_changed, jar_changed = digest(mine) != base, digest(shared) != base
        # A restarted browser may have lost its session cookies without anyone signing out.
        if restarted and mine is None and shared.get("expires", -1) < 0:
            i_changed = False
            jar_changed = True
        elif base and mine is None and alive({"expires": lasts}, now):
            jar_changed = False
        if base and shared is None:
            # Two bots may each have put off when the same login expires.
            keep_mine = key in dropped and dropped[key] in (passed.get(key), value_digest(mine))
        elif i_changed and jar_changed:
            keep_mine = strength.get(("here", site), 0) > strength.get(("jar", site), 0)
        else:
            keep_mine = i_changed
        value = mine if keep_mine else shared
        if value is None:
            jar.pop(key, None)
            if mine is not None:
                delete_here.append(mine)
            continue
        jar[key] = value
        dropped.pop(key, None)
        agreed[key] = [digest(value), value.get("expires", -1)]
        if digest(mine) != digest(value):
            set_here.append(value)
    own.update(seen=agreed, instance=instance, shared={**passed, **{key: value_digest(jar[key]) for key in agreed}})
    known = {key for other in state["profiles"].values() for key in other.get("seen", {})}
    state["dropped"] = {key: value for key, value in dropped.items() if key in known}
    return set_here, delete_here


class Browser:
    """The one browser-level CDP connection this needs."""

    def __init__(self, port):
        with urllib.request.urlopen("http://127.0.0.1:%d/json/version" % port, timeout=3) as response:
            path = "/" + json.load(response)["webSocketDebuggerUrl"].split("/", 3)[3]
        self.instance = path.rsplit("/", 1)[-1]
        self.next_id = 0
        self.buffer = b""
        self.socket = socket.create_connection(("127.0.0.1", port), timeout=5)
        key = base64.b64encode(os.urandom(16)).decode()
        self.socket.sendall(("GET %s HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                             "Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n" % (path, port, key)).encode())
        while b"\r\n\r\n" not in self.buffer:
            self.fill()
        head, self.buffer = self.buffer.split(b"\r\n\r\n", 1)
        if b" 101 " not in head.split(b"\r\n")[0]:
            raise RuntimeError("browser debugger rejected connection")

    def fill(self):
        chunk = self.socket.recv(1 << 16)
        if not chunk:
            raise RuntimeError("browser debugger disconnected")
        self.buffer += chunk

    def take(self, size):
        while len(self.buffer) < size:
            self.fill()
        taken, self.buffer = self.buffer[:size], self.buffer[size:]
        return taken

    def message(self):
        payload = b""
        while True:
            first, second = self.take(2)
            size = second & 127
            if size > 125:
                size = struct.unpack(">H" if size == 126 else ">Q", self.take(2 if size == 126 else 8))[0]
            part = self.take(size)
            if first & 15 == 8:
                raise RuntimeError("browser debugger closed")
            if first & 15 < 3:
                payload += part
                if first & 128:
                    return json.loads(payload)

    def call(self, method, **params):
        self.next_id += 1
        payload = json.dumps({"id": self.next_id, "method": method, "params": params}).encode()
        size = len(payload)
        head = bytes([129, 128 | size]) if size < 126 else (
            bytes([129, 254]) + struct.pack(">H", size) if size < 65536 else bytes([129, 255]) + struct.pack(">Q", size))
        mask = os.urandom(4)
        repeated = (mask * (size // 4 + 1))[:size]
        masked = (int.from_bytes(payload, "big") ^ int.from_bytes(repeated, "big")).to_bytes(size, "big")
        self.socket.sendall(head + mask + masked)
        while True:
            answer = self.message()
            if answer.get("id") == self.next_id:
                if "error" in answer:
                    raise RuntimeError(method + " failed")
                return answer["result"]


SETTABLE = ("name", "value", "path", "secure", "httpOnly", "sameSite", "expires", "priority",
            "sourceScheme", "sourcePort", "partitionKey")


def settable(cookie):
    given = {field: cookie[field] for field in SETTABLE if field in cookie}
    # A domain would let subdomains read a cookie that only its own host may.
    if cookie["domain"].startswith("."):
        given["domain"] = cookie["domain"]
    given["url"] = "%s://%s%s" % ("https" if cookie.get("secure") else "http", cookie["domain"].lstrip("."), cookie["path"])
    if given.get("expires", -1) < 0:
        given.pop("expires", None)
    return given


def write(browser, cookies):
    if not cookies:
        return
    try:
        browser.call("Storage.setCookies", cookies=[settable(cookie) for cookie in cookies])
    except RuntimeError:
        # One cookie the browser refuses fails the whole call.
        for cookie in cookies:
            try:
                browser.call("Storage.setCookies", cookies=[settable(cookie)])
            except RuntimeError:
                pass


def running_browser(profile):
    for path in glob.glob("/proc/[0-9]*/cmdline"):
        try:
            with open(path, "rb") as file:
                line = file.read().replace(b"\0", b" ").decode("utf-8", "replace")
        except OSError:
            continue
        home = re.search(r"--user-data-dir=(\S*/\.browser-profiles)/%s(?:\s|$)" % re.escape(profile), line)
        ports = re.findall(r"--remote-debugging-port=(\d+)", line)
        if home and ports and " --type=" not in line:
            return home.group(1), int(ports[-1])
    return None


def load(file):
    try:
        with open(file, "rb") as saved:
            return json.loads(zlib.decompress(saved.read()))
    except (FileNotFoundError, ValueError, zlib.error):
        return {}


def save(file, state):
    # Compressed, so a text search or file read by a bot does not spill cookies into its chat.
    with open(file + ".next", "wb") as saved:
        saved.write(zlib.compress(json.dumps(state).encode()))
    os.replace(file + ".next", file)


def forget(folder):
    """Drops every shared cookie, keeping only what a bot must not share or give back."""
    for file in glob.glob(os.path.join(folder, "shared-sign-ins-*")):
        if not re.search(r"-[0-9a-f]{32}$", file):
            continue
        with open(file + ".lock", "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            state = load(file)
            if state.get("cookies"):
                save(file, {"profiles": {name: {field: own[field] for field in ("private", "shared") if field in own}
                                         for name, own in state.get("profiles", {}).items()}})


def main():
    config = json.loads(sys.argv[1])
    os.umask(0o077)
    if config.get("forget"):
        return forget(".browser-profiles")
    found = running_browser(config["profile"])
    if not found:
        raise SystemExit(NO_BROWSER)
    folder, port = found
    file = os.path.join(folder, config["file"])
    with open(file + ".lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        state = load(file)
        profiles = state.get("profiles", {})
        for name in [name for name in profiles if not os.path.isdir(os.path.join(folder, name))]:
            del profiles[name]
        browser = Browser(port)
        cookies = browser.call("Storage.getCookies")["cookies"]
        left_out = [[site_of(host) for host in config.get(kind, [])] for kind in ("private", "restricted", "barred")]
        incoming, gone = merge(state, config["profile"], browser.instance, cookies, time.time(), *left_out)
        write(browser, incoming)
        write(browser, [{**cookie, "expires": 1} for cookie in gone])
        if incoming or gone:
            # A cookie the browser refused is still to be received, not signed out of here.
            before = {key_of(cookie): digest(cookie) for cookie in cookies}
            after = {key_of(cookie): cookie for cookie in browser.call("Storage.getCookies")["cookies"]}
            # What was taken back is done with only once the browser really dropped it.
            left = {site_of(cookie["domain"]) for cookie in after.values()}
            own = state["profiles"][config["profile"]]
            own["shared"] = {key: value for key, value in own["shared"].items() if site_of(json.loads(key)[1]) in left}
            for key in map(key_of, incoming):
                held = after.get(key)
                if digest(held) == before.get(key):
                    own["seen"][key] = held and [digest(held), held.get("expires", -1)]
        save(file, state)
    print(json.dumps({"received": len(incoming), "removed": len(gone), "shared": len(state["cookies"])}))


if __name__ == "__main__":
    main()
`;
