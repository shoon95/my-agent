#!/usr/bin/env bash
# 저장소의 한 커밋으로 본체와 봇 컴퓨터 이미지를 만들고 설치 명령을 보여 준다. 집 서버의 저장소에서 실행한다.
# 이미지는 이 컴퓨터의 Docker에만 남는다. 보관함에 올리거나 실행 중인 서비스를 바꾸지 않는다.
# 사용: personal/ops/build-core.sh [커밋]
set -euo pipefail
cd "$(dirname "$0")/../.."
commit="$(git rev-parse --verify "${1:-HEAD}^{commit}")"
memory="${BUILD_MEMORY:-4g}"
builder="my-agent-core-$$"

# 이미지와 같은 커밋의 스크립트로 만들고 설치한다.
git diff --quiet "$commit" -- personal/ops || {
  echo "이 폴더의 personal/ops가 커밋 ${commit:0:12}의 것과 달라서 만들지 않았어요." >&2
  echo "여기서 고친 파일이 있으면 치우고, 아래 명령으로 폴더를 옮긴 뒤 다시 실행하세요." >&2
  echo "git switch --detach ${commit:0:12}" >&2
  exit 1
}

# 강제로 꺼진 실행이 남긴 빌드 환경만 지운다. 이름 끝의 번호가 만든 프로세스다.
for old in $(docker buildx ls --format '{{.Builder.Name}}' | grep -E '^my-agent-core-[0-9]+$' | sort -u); do
  ps -p "${old##*-}" >/dev/null || docker buildx rm "$old" >/dev/null || true
done

work="$(mktemp -d)"
trap 'rm -rf "$work"; docker buildx rm "$builder" >/dev/null 2>&1 || true' EXIT

# 커밋에 든 파일만 재료로 쓴다. 저장소 폴더에 남은 설정과 자료는 이미지에 들어갈 수 없다.
git archive "$commit" | tar -x -C "$work"

build() {
  local role="$1" tag="my-agent-$1:${commit:0:12}"
  shift
  # 메모리를 제한한 별도 환경에서 만든다. 메모리가 모자라면 빌드만 실패하고 켜 둔 서비스는 그대로다.
  docker buildx create --name "$builder" --driver docker-container \
    --driver-opt "memory=$memory,memory-swap=$memory" >/dev/null
  docker buildx build --builder "$builder" --load --provenance=false --tag "$tag" \
    --label "my-agent.image=$role" --label "org.opencontainers.image.revision=$commit" "$@"
  # 중간 결과가 10GB를 넘으므로 이미지마다 바로 비운다.
  docker buildx rm "$builder" >/dev/null
  image="$(docker image inspect --format '{{.Id}}' "$tag")"
}

build app --build-arg "GIT_SHA=$commit" --build-arg EXPO_PUBLIC_MOA=1 \
  --file "$work/infra/compose/Dockerfile" "$work"
app="$image"
bash "$work/infra/compose/check-image.sh" "$app" "$(docker version --format '{{.Server.Os}}/{{.Server.Arch}}')"
build computer "$work/infra/sandboxes/computer"

echo
echo "커밋 $commit 으로 두 이미지를 만들었어요. 본체 설치 폴더에서 아래 명령으로 설치하세요."
echo "python3 \"$PWD/personal/ops/enable-computers.py\" <호스트명> $image $app"
