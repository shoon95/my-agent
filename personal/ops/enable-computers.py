"""Enable the Docker supervisor and install the core images on a prepared single-user server.

받는 이미지는 두 가지다. 원본 프로젝트의 다이제스트는 예전처럼 supervisor와 봇 컴퓨터에만 쓴다.
build-core.sh로 만든 우리 이미지는 이미지 ID로 고정하고 본체 전체에 쓴다.
"""

import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import time
from pathlib import Path

import yaml

FILES = {".env": "next.env", "compose.yaml": "next.yaml"}
BACKUPS = Path("before-core")
IMAGE_ID = r"sha256:[a-f0-9]{64}"
# 직접 고치다 깨진 compose.yaml을 읽을 때 나는 오류.
UNREADABLE = (yaml.YAMLError, AttributeError, KeyError, TypeError)
# compose.yaml이 있는 폴더를 기준으로 한 개인 비서의 소켓 폴더와, 컨테이너 안의 자리.
LINK = "../rakazo-personal/assistant-link"
MOUNT = "/run/private-assistant"
CONNECT = """
const socket = require('node:net').connect(process.argv[1], () => process.exit(0));
socket.on('error', (error) => { console.error(error.message); process.exit(1); });
"""


def docker(*args):
    return subprocess.run(
        ["docker", *args], check=True, stdout=subprocess.PIPE, text=True
    ).stdout


def is_upstream(image):
    return re.fullmatch(
        r"ghcr.io/elie222/rakazo/(computer|app)@sha256:[a-f0-9]{64}", image
    )


def own_build(image):
    """build-core.sh가 이미지에 적은 역할과 커밋. 그 스크립트로 만들지 않았으면 (None, None)이다."""
    if not re.fullmatch(IMAGE_ID, image):
        return None, None
    labels = json.loads(
        docker("image", "inspect", "--format", "{{json .Config.Labels}}", image)
    )
    labels = labels or {}
    return labels.get("my-agent.image"), labels.get("org.opencontainers.image.revision")


def runs_own(services):
    """우리 이미지로 설치한 설정인지 본다. 원본 이미지로 켠 supervisor는 ID가 아니라 주소로 적혀 있다."""
    return re.fullmatch(IMAGE_ID, services.get("supervisor", {}).get("image", ""))


def before_own():
    """우리 이미지를 쓰기 전에 저장한 설정 가운데 가장 최근 것."""
    for file in sorted(BACKUPS.glob("*/compose.yaml"), reverse=True):
        try:
            if not runs_own(yaml.safe_load(file.read_text())["services"]):
                return file.parent
        except UNREADABLE:
            continue
    raise ValueError(f"The core runs our image and {BACKUPS} has no settings from before it")


def check_link(app):
    """본체와 같은 조건(이미지의 사용자, 권한 없음, 읽기 전용)에서 개인 비서 소켓이 열리는지 본다."""
    link = Path(LINK).resolve()
    # 폴더가 없을 때 Docker가 root 소유로 만들면 개인 비서가 소켓을 만들지 못한다.
    if not (link / "context.sock").is_socket():
        raise ValueError(f"Start the personal assistant first: no socket in {link}")
    try:
        docker(
            "run",
            "--rm",
            "--network=none",
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges:true",
            f"--volume={link}:{MOUNT}:ro",
            "--entrypoint=node",
            app,
            "-e",
            CONNECT,
            f"{MOUNT}/context.sock",
        )
    except subprocess.CalledProcessError:
        raise ValueError(
            f"The core cannot open the personal assistant socket. {link} belongs to user"
            f" {link.stat().st_uid}; the core runs as user 1000."
        ) from None


def install_own(services, upstream, app):
    """본체의 모든 서비스를 우리 이미지로 바꾸고 개인용 설정을 켠다."""
    for name in ["api", "worker", "web", "migrate"]:
        services[name]["image"] = app
        # 이미지가 새로 읽는 설정 이름을 더한다. 이미 정해 둔 값은 그대로 둔다.
        services[name]["environment"] = {
            **upstream[name]["environment"],
            **services[name]["environment"],
        }
    for name in ["api", "worker"]:
        services[name]["environment"].update(
            PERSONAL_ASSISTANT_SOCKET=f"{MOUNT}/context.sock",
            MCP_OAUTH_GOOGLE_NARROW_SCOPES="true",
        )
        services[name]["volumes"] = [
            volume for volume in services[name]["volumes"] if MOUNT not in str(volume)
        ] + [f"{LINK}:{MOUNT}:ro"]


def entries(env, compose):
    """설정의 이름과 값. .env에서 대문자 이름으로 시작하지 않는 줄은 앞 값의 일부일 수 있어 뺀다."""
    found = dict(re.findall(r"^([A-Z][A-Z0-9_]*)=(.*)$", Path(env).read_text(), re.M))
    services = yaml.safe_load(Path(compose).read_text())["services"]
    for service, options in services.items():
        for option, value in options.items():
            if isinstance(value, dict):
                for key, item in value.items():
                    found[f"{service}.{option}.{key}"] = item
            else:
                found[f"{service}.{option}"] = value
    return found


def changed_names():
    """바뀌거나 지워지는 설정의 이름. 값은 비밀일 수 있어 보여 주지 않는다."""
    after = entries(*FILES.values())
    return [
        name
        for name, value in entries(*FILES).items()
        if (name not in after or after[name] != value)
        # 설치할 때마다 바뀌는 이미지 두 자리는 뺀다.
        and not name.endswith((".image", ".RAKAZO_COMPUTER_IMAGE"))
    ]


def apply():
    """준비한 설정을 검사하고, 지금 설정을 before-core에 남긴 다음 바꾼다."""
    try:
        replace_settings()
    finally:
        # 멈췄을 때 비밀번호가 든 준비 파일을 남기지 않는다.
        for prepared in FILES.values():
            Path(prepared).unlink(missing_ok=True)


def replace_settings():
    subprocess.run(
        [
            "docker",
            "compose",
            "--env-file",
            "next.env",
            "-f",
            "next.yaml",
            "config",
            "-q",
        ],
        check=True,
    )
    if all(
        Path(file).read_bytes() == Path(prepared).read_bytes()
        for file, prepared in FILES.items()
    ):
        print("The settings are already in place")
        return
    # 이름이 초 단위라 같은 이름이 있으면 다음 초를 기다린다.
    while (backup := BACKUPS / time.strftime("%Y%m%d-%H%M%S")).exists():
        time.sleep(0.1)
    backup.mkdir(mode=0o700, parents=True)
    for file in FILES:
        shutil.copy2(file, backup / file)
    print(f"Saved the previous settings in {backup}")
    try:
        changed = changed_names()
    except UNREADABLE:
        # 지금 파일이 깨져서 되돌리는 것일 수 있으니 비교만 건너뛴다.
        changed = []
        print("Cannot list what changes: the current settings are not readable")
    if changed:
        print("Changed or removed:", ", ".join(changed))
    for file, prepared in FILES.items():
        os.replace(prepared, file)


def restore(folder):
    """저장해 둔 설정으로 되돌린다. DB는 바꾸지 않는다."""
    for file, prepared in FILES.items():
        shutil.copy2(Path(folder) / file, prepared)
    apply()


def configure(host, computer, supervisor):
    if not re.fullmatch(r"[a-z0-9-]+(?:\.[a-z0-9-]+)+", host):
        raise ValueError("Expected a DNS name")
    config = yaml.safe_load(Path("compose.yaml").read_text())
    services = config["services"]
    if is_upstream(computer) and is_upstream(supervisor):
        if runs_own(services):
            command = ["python3", sys.argv[0], "--restore", str(before_own())]
            raise ValueError(
                f"The core runs our image. Go back with: {shlex.join(command)}"
            )
        source = Path("upstream.yml").read_text()
        own = False
    else:
        role, commit = own_build(supervisor)
        if role != "app" or not commit or own_build(computer) != ("computer", commit):
            raise ValueError("Use verified image digests, or one build-core.sh result")
        server = docker("version", "--format", "{{.Server.Arch}}")
        for image in [computer, supervisor]:
            built = docker("image", "inspect", "--format", "{{.Architecture}}", image)
            if built != server:
                raise ValueError(
                    f"Build on this server: it is {server.strip()}, the image is {built.strip()}"
                )
        # 이미지와 같은 커밋의 설정을 쓴다.
        source = docker(
            "run",
            "--rm",
            "--network=none",
            "--entrypoint=cat",
            supervisor,
            "/app/infra/compose/docker-compose.images.yml",
        )
        check_link(supervisor)
        own = True
    upstream = yaml.safe_load(source)["services"]
    for name in ["computer", "supervisor"]:
        services[name] = upstream[name]
    services["computer"]["image"] = computer
    services["supervisor"]["image"] = supervisor
    services["supervisor"]["environment"].update(
        RAKAZO_COMPUTER_IMAGE=computer,
        SANDBOX_COMPUTER_EGRESS="restricted",
        SANDBOX_COMPUTER_DNS="1.1.1.1,8.8.8.8",
    )
    services["api"]["environment"]["RAKAZO_DESKTOP_PHONE_PAIRING"] = "true"
    for name in ["worker", "api"]:
        services[name]["depends_on"]["supervisor"] = upstream[name]["depends_on"][
            "supervisor"
        ]
        services[name]["environment"].update(
            SANDBOX_MAX_COMPUTERS_PER_USER="2",
            SANDBOX_MAX_COMPUTERS_PER_SPACE="2",
        )
    if own:
        install_own(services, upstream, supervisor)
    for name, service in services.items():
        if name != "supervisor" and "docker.sock" in str(service):
            raise ValueError("Unexpected Docker access")
    origin = "https://" + host
    settings = {
        "SANDBOX_PROVIDER": "docker",
        "RAKAZO_ALLOWED_HOSTS": host,
        "WEB_ORIGIN": origin,
        "API_URL": origin,
        "RAKAZO_EXTRA_AUTH_ORIGINS": origin + ",http://127.0.0.1:18494",
        "SIGNUPS_ENABLED": "false",
        "RAKAZO_FIRST_ACCOUNT_SETUP": "false",
    }
    # Keep the existing loopback login and cookie names for the private Mac launcher.
    env = [
        line
        for line in Path(".env").read_text().splitlines()
        if line.partition("=")[0] not in settings
    ]
    env.extend(f"{key}={value}" for key, value in settings.items())
    Path("next.yaml").write_text(yaml.safe_dump(config, sort_keys=False))
    Path("next.env").write_text("\n".join(env) + "\n")
    apply()


if __name__ == "__main__":
    os.umask(0o077)
    try:
        if sys.argv[1] == "--restore":
            restore(sys.argv[2])
        else:
            configure(*sys.argv[1:])
    except yaml.YAMLError as error:
        # 원래 오류는 근처 줄을 그대로 보여 주는데, 거기에 비밀번호가 있을 수 있다.
        mark = getattr(error, "problem_mark", None)
        sys.exit(f"Cannot read the YAML settings (line {mark.line + 1 if mark else '?'})")
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
