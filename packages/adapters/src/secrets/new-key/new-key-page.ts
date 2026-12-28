import { createHash } from "node:crypto";
import type { BrowserSnapshotNode } from "@rakazo/adapter-kit";

/** 키를 읽는 데 쓰는 화면의 일부. 이 글자는 서버 안에서만 쓰고 모델에 넘기지 않는다. */
export type KeyPage = { url: string; tree?: string; elements?: BrowserSnapshotNode[] };

/** 승인 카드가 보여 주고, 누르기 직전에 다시 견줄 화면의 상태. */
export type NewKeyPage = {
  origin: string;
  /** 주소와 화면의 모든 칸을 견줄 값. 다른 프로젝트나 바뀐 권한이면 달라진다. */
  mark: string;
  button: string;
  /** 화면에서 지금 켜져 있는 칸과 고른 값. */
  selected: string[];
};

/** 카드에 다 보일 수 있는 만큼. 넘으면 승인을 받지 않는다. */
const MAX_SELECTED_TEXT = 2_000;
const CHECKABLE = new Set(["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"]);
/** 만들거나 보여 준다는 말. 여기 없는 말이면 누르지 않고 사용자에게 받는 길로 간다. */
const MAKES =
  /\b(?:create|generate|issue|make|reveal|show|view|crear|generar|mostrar|criar|gerar|créer|générer|afficher|erstellen|generieren|erzeugen|anzeigen)\b|만들기|만들|생성하기|생성|발급받기|발급|보기|표시|作成|生成|発行|表示|创建|新建|显示|建立|顯示/gi;
/** 만드는 것이 키라는 말. 비밀번호는 계정의 것이 아니라 앱 비밀번호일 때만 친다. */
const KEY_WORD =
  /\b(?:keys?|tokens?|secrets?|credentials?|app(?:lication)?[\s-]passwords?|claves?|chaves?|clés?|jetons?|schlüssel)\b|키|토큰|시크릿|앱\s*(?:비밀번호|암호)|キー|トークン|シークレット|アプリ\s*パスワード|密钥|令牌|应用(?:专用)?密码|金鑰|密鑰|權杖|應用程式密碼/i;
/** 이름의 맨 앞에 있을 때만 만든다는 뜻인 말. "Save new token"과 "토큰 새로고침"은 아니다. */
const STARTS_NEW = /^[^\p{L}\p{N}]*(?:new\b|새(?=\s|[^\p{L}]))/iu;
const FILLER = /\b(?:a|an|the|new|now|it|my)\b|새로|새|[^\p{L}\p{N}]/giu;

/** "Create key"나 "만들기"처럼 키를 만들거나 보여 주는 단추. "Create project"는 아니다. */
function makesKey(name: string): boolean {
  const rest = name.replace(MAKES, "");
  if (KEY_WORD.test(name)) return rest !== name || STARTS_NEW.test(name);
  return rest !== name && !rest.replace(FILLER, "");
}

/** 만든다는 말이 함께 있어도 이미 쓰는 키를 없애거나 바꾸거나, 가진 키나 로그인 수단을 등록하거나, 돈이 드는 단추. */
const UNSAFE_BUTTON =
  /\b(?:delete|remove|revoke|disable|deactivate|destroy|cancel|rotate|regenerate|refresh|renew|reset|change|update|register|save|security|recovery|backup|passkeys?|replace|ssh|gpg|public|existing|import|upload|pay|buy|purchase|subscribe|upgrade)\b|삭제|제거|폐기|해지|취소|비활성|재생성|재발급|새로\s*고침|갱신|변경|저장|보안\s*키|복구|백업|패스\s*키|교체|초기화|공개\s*키|기존|가져오기|등록|결제|구매|구독|업그레이드|削除|再生成|再発行|更新|登録|セキュリティ|復旧|リカバリー|バックアップ|パスキー|删除|重新|刷新|恢复|备份|安全密钥|通行密钥|刪除|安全金鑰|通行金鑰|復原|備份/i;
const PRESSABLE = new Set(["button", "link", "menuitem"]);
// 단어 전체가 키 모양일 때만 읽는다. 줄여 보여 준 값("sk-ab…", "sk-ab...yz")과 주소는 맞지 않는다.
const KEY = /^(?:\d+:)?(?=[^\d]*\d)(?=[^A-Za-z]*[A-Za-z])(?!.*\.\.)[A-Za-z0-9_\-.~+/=|]{16,512}$/;
/** 도우미가 본문 뒤에 붙이는 단추와 칸의 줄. 값을 100자에서 자르므로 키는 여기서 읽지 않는다. */
const CONTROL_LINE = /^\s*- \S.*\[([^\]]*)\bref=(e\d+)/;
const TEXT_CUT = /^\[page text: showing first (\d+) of \d+ characters\]$/;

/** 도우미가 붙인 단추와 칸의 줄을 뺀 본문. 잘린 본문의 마지막 단어는 키의 앞부분일 수 있어 버린다. */
export function pageText(page: KeyPage): string {
  const lines = (page.tree ?? "").split("\n");
  let head = 0;
  let cut: number | undefined;
  while (lines[head]?.startsWith("[controls: ") || TEXT_CUT.test(lines[head] ?? "")) {
    const found = TEXT_CUT.exec(lines[head]!);
    if (found) cut = Number(found[1]);
    head += 1;
  }
  const shown = lines.slice(head);
  const body = cut === undefined ? shown.filter((line) => !CONTROL_LINE.test(line)) : shown;
  const rest = [...body.join("\n")];
  const text = rest.slice(0, cut).join("");
  return cut === undefined ? text : text.replace(/\S*$/, "");
}

/** 화면에 보이는 키 모양의 값들. 모양을 아는 키는 `shape`로 찾는다. */
export function keysOn(page: KeyPage, shape = KEY): Set<string> {
  const words = pageText(page).split(/[\s"'`<>()[\]{},;]+/);
  for (const { value } of page.elements ?? []) if (value) words.push(value.trim());
  return new Set(words.filter((word) => shape.test(word) && !/^[/.]/.test(word)));
}

/** `before`에 없던 키. `startsWith`가 있으면 그렇게 시작하는 값만 본다. */
export function newKeys(before: Set<string>, page: KeyPage, startsWith = ""): string[] {
  return [...keysOn(page)].filter((key) => !before.has(key) && key.startsWith(startsWith));
}

/** 누를 단추. */
export function keyButton(page: KeyPage, ref: string): BrowserSnapshotNode | undefined {
  return (page.elements ?? []).find((item) => item.ref === ref && PRESSABLE.has(item.role));
}

/** 화면을 승인 카드에 쓸 모양으로 줄인다. HTTPS가 아니거나 카드에 다 못 담는 화면이면 없다. */
export function newKeyPage(page: KeyPage, button: BrowserSnapshotNode): NewKeyPage | undefined {
  const url = URL.parse(page.url);
  const name = button.name.replace(/\s+/g, " ").trim();
  if (url?.protocol !== "https:" || !name) return undefined;
  if (!makesKey(name) || UNSAFE_BUTTON.test(name)) return undefined;
  const chosen = chosenOn(page);
  if (!chosen) return undefined;
  const { selected, lines } = chosen;
  if (selected.join(", ").length > MAX_SELECTED_TEXT) return undefined;
  const controls = (page.elements ?? []).map(({ ref, role, name, value, options }) => [
    ref,
    role,
    name,
    value,
    options?.filter((option) => option.selected).map((option) => option.label),
  ]);
  return {
    origin: url.origin,
    mark: createHash("sha256")
      .update(JSON.stringify([url.href, controls, lines]))
      .digest("hex"),
    button: name,
    selected,
  };
}

/** 화면에서 켜져 있는 칸과 고른 값. 다 읽지 못한 화면이면 없다. `lines`는 화면의 칸을 적은 줄이다. */
export function chosenOn(page: KeyPage): { selected: string[]; lines: string[] } | undefined {
  // 도우미가 칸을 다 읽지 못했으면 무엇이 켜져 있는지 알 수 없다.
  if (/^\[controls: showing /m.test(page.tree ?? "")) return undefined;
  const elements = page.elements ?? [];
  // 목록을 다 읽지 못했으면 무엇을 골랐는지 알 수 없다. 여럿 고르는 목록도 combobox로 나올 수 있다.
  if (elements.some((item) => item.optionsTotal)) return undefined;
  // 직접 만든 목록의 고른 항목과 눌린 단추는 값이 아니라 줄의 표시로만 나온다.
  const lines = (page.tree ?? "").split("\n").filter((line) => CONTROL_LINE.test(line));
  const picked = new Set(
    lines.flatMap((line) => {
      const [, shown = "", ref = ""] = CONTROL_LINE.exec(line)!;
      return /\b(?:selected|pressed)\b(?!=false)/.test(shown) ? [ref] : [];
    }),
  );
  const selected = elements
    .flatMap((item) => {
      if (picked.has(item.ref)) return [item.name || "?"];
      if (CHECKABLE.has(item.role) && item.value === "checked") return [item.name || "?"];
      const chosen = (item.options ?? []).filter((option) => option.selected);
      return chosen.map((option) => (item.name ? `${item.name}: ${option.label}` : option.label));
    })
    .map((text) => text.replace(/\s+/g, " ").trim());
  return { selected, lines };
}

export function sameKeyPage(left: NewKeyPage, right: NewKeyPage): boolean {
  return left.mark === right.mark && left.button === right.button;
}
