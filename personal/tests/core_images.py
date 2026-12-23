"""본체 이미지를 만들고 설치하는 스크립트가 받고, 거절하고, 되돌리는지 본다.

임시 폴더에 가짜 설치를 만들고 docker는 가짜 명령으로 바꾼다. 실제 이미지나 컨테이너는 쓰지 않는다.
"""

import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
OPS = ROOT / "personal/ops"
COMPOSE = ROOT / "infra/compose/docker-compose.images.yml"
APP, COMPUTER, OTHER, FOREIGN, ARM, NEXT, BARE_APP, BARE_COMPUTER = (
    f"sha256:{digit * 64}" for digit in "abcdef12"
)
IMAGES = {
    APP: ("app", "commit-1", "amd64"),
    COMPUTER: ("computer", "commit-1", "amd64"),
    OTHER: ("computer", "commit-2", "amd64"),
    FOREIGN: (None, None, "amd64"),
    ARM: ("app", "commit-1", "arm64"),
    NEXT: ("app", "commit-2", "amd64"),
    BARE_APP: ("app", None, "amd64"),
    BARE_COMPUTER: ("computer", None, "amd64"),
}
UPSTREAM = [
    f"ghcr.io/elie222/rakazo/{name}@sha256:{'f' * 64}" for name in ["computer", "app"]
]
FAKE_DOCKER = f"""#!{sys.executable}
import json, os, sys
args = sys.argv[1:]
images = json.loads(os.environ["IMAGES"])
if args[:2] == ["image", "inspect"]:
    if args[-1] not in images:
        sys.exit("No such image")
    role, commit, arch = images[args[-1]]
    labels = {{"my-agent.image": role, "org.opencontainers.image.revision": commit}}
    print(arch if "Architecture" in args[3] else json.dumps(labels if role else None))
elif args[0] == "version":
    print("amd64")
elif "--entrypoint=cat" in args:
    print(open({str(COMPOSE)!r}).read())
elif "--entrypoint=node" in args:
    sys.exit(os.environ.get("CONNECT_ERROR"))
elif args[:2] == ["buildx", "ls"]:
    print(os.environ["BUILDERS"])
elif args[:2] == ["buildx", "rm"]:
    sys.stderr.write("removed " + args[2] + "\\n")
elif args[0] == "compose":
    sys.exit(os.environ.get("CONFIG_ERROR"))
else:
    sys.exit("Unexpected docker command: " + " ".join(args))
"""


class CoreImages(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        self.core = root / "rakazo-core"
        self.link = root / "rakazo-personal/assistant-link"
        self.link.mkdir(parents=True)
        self.core.mkdir()
        (root / "bin").mkdir()
        fake = root / "bin/docker"
        fake.write_text(FAKE_DOCKER)
        fake.chmod(0o755)
        self.env = {
            **os.environ,
            "PATH": f"{fake.parent}:{os.environ['PATH']}",
            "IMAGES": json.dumps(IMAGES),
        }
        shutil.copy(COMPOSE, self.core / "upstream.yml")
        self.run_script("prepare-core.py")
        # 소켓 주소는 길이 제한이 있어 그 폴더에서 짧은 이름으로 만든다.
        self.listener = socket.socket(socket.AF_UNIX)
        self.addCleanup(self.listener.close)
        here = os.getcwd()
        os.chdir(self.link)
        self.listener.bind("context.sock")
        os.chdir(here)
        self.before = self.settings()

    def run_script(self, name, *args, **env):
        return subprocess.run(
            [sys.executable, "-B", OPS / name, *args],
            cwd=self.core,
            env={**self.env, **env},
            capture_output=True,
            text=True,
        )

    def install(self, computer, app, **env):
        return self.run_script(
            "enable-computers.py", "moa.example.com", computer, app, **env
        )

    def settings(self):
        return [(self.core / name).read_bytes() for name in [".env", "compose.yaml"]]

    def backups(self):
        """저장한 순서대로 (폴더, 내용)."""
        return [
            (folder, [(folder / name).read_bytes() for name in [".env", "compose.yaml"]])
            for folder in sorted((self.core / "before-core").glob("*"))
        ]

    def services(self):
        return yaml.safe_load((self.core / "compose.yaml").read_text())["services"]

    def refused(self, result, reason):
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(reason, result.stderr)
        self.assertNotIn("Traceback", result.stderr)
        self.assertEqual(self.settings(), self.before)
        self.assertEqual(self.backups(), [])

    def test_installs_our_images_and_goes_back(self):
        result = self.install(COMPUTER, APP)
        self.assertEqual(result.returncode, 0, result.stderr)
        services = self.services()
        for name in ["api", "worker", "web", "migrate", "supervisor"]:
            self.assertEqual(services[name]["image"], APP)
        self.assertEqual(services["computer"]["image"], COMPUTER)
        link = "../rakazo-personal/assistant-link:/run/private-assistant:ro"
        for name, service in services.items():
            personal = name in ["api", "worker"]
            settings = service.get("environment", {})
            self.assertEqual(link in service.get("volumes", []), personal, name)
            self.assertEqual(
                settings.get("PERSONAL_ASSISTANT_SOCKET"),
                "/run/private-assistant/context.sock" if personal else None,
            )
            self.assertEqual(
                settings.get("MCP_OAUTH_GOOGLE_NARROW_SCOPES"),
                "true" if personal else None,
            )
        # 다시 실행해도 마운트가 늘지 않고, 바뀐 것이 없으면 저장하지 않는다.
        self.assertEqual(self.install(COMPUTER, APP).returncode, 0)
        self.assertEqual(self.services(), services)
        ((backup, saved),) = self.backups()
        self.assertEqual(saved, self.before)
        restored = self.run_script("enable-computers.py", "--restore", backup)
        self.assertEqual(restored.returncode, 0, restored.stderr)
        self.assertEqual(self.settings(), self.before)

    def test_saves_the_settings_before_every_change(self):
        def add(line):
            with (self.core / ".env").open("a") as file:
                file.write(line + "\n")
            return self.settings()

        self.install(COMPUTER, APP)
        # 같은 이미지로 다시 설치해도, 1초 안에 이어서 돌려도 바꾸기 직전 설정이 따로 남는다.
        edited = add("WEB_ORIGIN=https://home.example.net")
        reinstalled = self.install(COMPUTER, APP)
        self.assertEqual(reinstalled.returncode, 0, reinstalled.stderr)
        self.assertNotIn(b"home.example.net", self.settings()[0])
        with_key = add("KEY_ADDED_LATER=secret-value\nPOSTGRES_IMAGE=postgres:custom")
        original = self.backups()[0][0]
        restored = self.run_script("enable-computers.py", "--restore", original)
        self.assertEqual(self.settings(), self.before)
        self.assertEqual(
            [saved for _, saved in self.backups()], [self.before, edited, with_key]
        )
        # 바뀌거나 지워진 설정은 이름만 보여 준다.
        self.assertIn("WEB_ORIGIN", reinstalled.stdout)
        self.assertNotIn("home.example.net", reinstalled.stdout)
        self.assertIn("KEY_ADDED_LATER", restored.stdout)
        self.assertIn("POSTGRES_IMAGE", restored.stdout)
        self.assertNotIn("secret-value", restored.stdout)

    def test_keeps_values_already_set_in_the_core(self):
        compose = self.core / "compose.yaml"
        config = yaml.safe_load(compose.read_text())
        settings = config["services"]["api"]["environment"]
        settings["MAX_UPLOAD_SIZE_MB"] = "100"
        del settings["LOG_LEVEL"]
        compose.write_text(yaml.safe_dump(config))
        self.assertEqual(self.install(COMPUTER, APP).returncode, 0)
        settings = self.services()["api"]["environment"]
        self.assertEqual(settings["MAX_UPLOAD_SIZE_MB"], "100")
        self.assertIn("LOG_LEVEL", settings)

    def test_points_back_to_the_settings_before_our_images(self):
        self.install(COMPUTER, APP)
        self.install(OTHER, NEXT)
        (original, _), _ = self.backups()
        refused = self.install(*UPSTREAM)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn(f"--restore before-core/{original.name}", refused.stderr)
        shutil.rmtree(self.core / "before-core")
        refused = self.install(*UPSTREAM)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn("before-core has no settings from before it", refused.stderr)
        self.assertNotIn("Traceback", refused.stderr)

    def test_keeps_upstream_images_working(self):
        result = self.install(*UPSTREAM)
        self.assertEqual(result.returncode, 0, result.stderr)
        services = self.services()
        self.assertEqual(services["supervisor"]["image"], UPSTREAM[1])
        self.assertIn("RAKAZO_IMAGE", services["api"]["image"])
        self.assertNotIn("private-assistant", (self.core / "compose.yaml").read_text())
        self.assertEqual([saved for _, saved in self.backups()], [self.before])

    def test_refuses_other_images_before_changing_anything(self):
        digests = "Use verified image digests"
        for computer, app, reason in [
            ("my-agent-computer:latest", "my-agent-app:latest", digests),
            (COMPUTER, FOREIGN, digests),
            (APP, COMPUTER, digests),
            (OTHER, APP, digests),
            (BARE_COMPUTER, BARE_APP, digests),
            (UPSTREAM[0], APP, digests),
            (COMPUTER, ARM, "the image is arm64"),
            (COMPUTER, f"sha256:{'0' * 64}", "No such image"),
        ]:
            with self.subTest(computer=computer, app=app):
                self.refused(self.install(computer, app), reason)

    def test_refuses_when_the_core_cannot_use_the_assistant(self):
        self.refused(
            self.install(COMPUTER, APP, CONNECT_ERROR="connect EACCES"),
            "cannot open the personal assistant socket",
        )
        self.refused(self.install(COMPUTER, APP, CONFIG_ERROR="bad"), "bad")
        (self.link / "context.sock").unlink()
        self.refused(self.install(COMPUTER, APP), "Start the personal assistant first")

    def test_hides_the_line_that_breaks_the_yaml(self):
        compose = self.core / "compose.yaml"
        broken = compose.read_text() + "PASSWORD: secret-value: broken\n"
        compose.write_text(broken)
        self.before = self.settings()
        result = self.install(COMPUTER, APP)
        self.refused(result, "Cannot read the YAML settings (line ")
        self.assertNotIn("secret-value", result.stdout + result.stderr)

    def test_goes_back_from_settings_broken_by_hand(self):
        self.install(COMPUTER, APP)
        original = self.backups()[0][0]
        compose = self.core / "compose.yaml"
        for broken in ["services: [", ""]:
            installed = compose.read_text()
            compose.write_text(broken)
            restored = self.run_script("enable-computers.py", "--restore", original)
            self.assertEqual(restored.returncode, 0, restored.stderr)
            self.assertEqual(self.settings(), self.before)
            compose.write_text(installed)
        # 깨진 설정이 가장 최근 백업이어도 그 앞의 원본 설정을 찾는다.
        refused = self.install(*UPSTREAM)
        self.assertIn(f"--restore before-core/{original.name}", refused.stderr)

    def test_leaves_no_prepared_settings_when_it_stops(self):
        result = self.install(COMPUTER, APP, CONFIG_ERROR="bad config")
        self.refused(result, "config")
        self.assertEqual(list(self.core.glob("next.*")), [])

    def test_lists_a_removed_setting_that_had_no_value(self):
        self.install(COMPUTER, APP)
        original = self.backups()[0][0]
        compose = self.core / "compose.yaml"
        config = yaml.safe_load(compose.read_text())
        config["services"]["api"]["environment"]["PASSED_FROM_HOST"] = None
        compose.write_text(yaml.safe_dump(config))
        restored = self.run_script("enable-computers.py", "--restore", original)
        self.assertIn("api.environment.PASSED_FROM_HOST", restored.stdout)

    def test_builds_only_with_the_scripts_of_that_commit(self):
        repository = self.core.parent / "repository"
        script = repository / "personal/ops/build-core.sh"
        script.parent.mkdir(parents=True)
        shutil.copy(OPS / "build-core.sh", script)

        def git(*args):
            identity = ["-c", "user.name=t", "-c", "user.email=t@example.com"]
            subprocess.run(["git", *identity, *args], cwd=repository, check=True)

        git("init", "--quiet")
        git("add", ".")
        git("commit", "--quiet", "--message=one")
        with script.open("a") as file:
            file.write("# 다음 버전\n")
        git("commit", "--quiet", "--all", "--message=two")
        result = subprocess.run(
            [script, "HEAD~1"], env=self.env, capture_output=True, text=True
        )
        self.assertEqual(result.returncode, 1)
        self.assertIn("git switch --detach", result.stderr)
        # 가짜 docker는 모르는 명령을 오류로 알린다. 만들기까지 가지 않았다.
        self.assertNotIn("docker", result.stderr)

        # 꺼진 실행이 남긴 빌드 환경만 지운다. 1번은 다른 사용자가 켠, 살아 있는 프로세스다.
        ended = subprocess.Popen(["true"])
        ended.wait()
        builders = [f"my-agent-core-{end}" for end in ["prod", 1, os.getpid(), ended.pid]]
        result = subprocess.run(
            [script],
            env={**self.env, "BUILDERS": "\n".join([*builders, "default"])},
            capture_output=True,
            text=True,
        )
        self.assertEqual(
            [line for line in result.stderr.splitlines() if "removed" in line],
            [f"removed {builders[-1]}"],
        )


if __name__ == "__main__":
    unittest.main()
