import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const module = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../modules/rakazo-notifications/android/src/main/java/com/rakazo/notifications",
);
const files = readdirSync(module)
  .filter((name) => name.endsWith(".kt"))
  .map((name) => ({ name, source: readFileSync(resolve(module, name), "utf8") }));
const source = (file: string) => files.find(({ name }) => name === file)?.source;
const PUTS_WORDS =
  /setContentTitle|setContentText|setSubText|setTicker|setLargeIcon|setConversationTitle|bigText\(|addMessage|setName\(|setStyle\(Notification\.(?!BigText)/;

describe("알림에 내용 보이기", () => {
  it("알림에 넣는 말은 보여도 되는지 확인한 `shown`이거나, 아래에 까닭을 적은 것뿐이다", () => {
    for (const { name, source } of files)
      for (const [line] of source.matchAll(/val shown\b.*/g))
        expect(line, name).toMatch(/^val shown = NotificationContent\.allowed\(/);

    const others = files.flatMap(({ name, source }) =>
      source
        .split("\n")
        .filter((line) => PUTS_WORDS.test(line) && !/\bshown\./.test(line))
        .map((line) => `${name}: ${line.trim()}`),
    );
    expect(
      others.sort(),
      "이름이나 메시지를 넣는다면 NotificationContent.allowed를 거친다",
    ).toEqual([
      // 누가 걸었는지 알아야 받을지 정할 수 있어 가리지 않는다.
      'IncomingCalls.kt: .setSmallIcon(R.drawable.ic_rakazo_notification).setContentTitle(call.optString("botName"))',
      'IncomingCalls.kt: Person.Builder().setName(call.optString("botName", "Rakazo")).setImportant(true).build(), decline, answer))',
      "IncomingCalls.kt: if (Build.VERSION.SDK_INT >= 31) builder.setStyle(Notification.CallStyle.forIncomingCall(",
      // 정해진 말과 수만 쓴다.
      'PersonalMail.kt: .setContentText("오늘 화면에서 내용을 확인하세요.").setContentIntent(open).build())',
      'PersonalMail.kt: .setContentTitle("확인할 중요 메일이 있어요")',
      "PersonalNotices.kt: .setContentText(kind.text)",
      "PersonalNotices.kt: .setContentTitle(kind.title)",
      "QuietNewsPhone.kt: .setContentText(copy.getString(R.string.rakazo_quiet_chats, unread.size))",
      "QuietNewsPhone.kt: .setContentTitle(copy.getString(R.string.rakazo_quiet_over))",
      // 통화 중에 바뀌면 다시 그려야 해서 제 이름을 스스로 가린다.
      "RakazoCallService.kt: .setContentText(if (shows) microphone else null)",
      "RakazoCallService.kt: .setContentTitle(if (shows) title else microphone)",
      "RakazoNotificationService.kt: .setContentTitle(mail.standbyTitle())",
      // `shown.sender`에서 온 것과 앱 이름이다.
      "SenderPush.kt: .setName(sender.name)",
      "SenderPush.kt: portrait?.let(builder::setLargeIcon)",
      "SenderPush.kt: val user = Person.Builder().setName(context.applicationInfo.loadLabel(context.packageManager)).build()",
    ]);
    expect(source("SenderPush.kt")).toContain("val sender = shown.sender ?: return");
  });

  it("가리는 순간 떠 있던 내용을 거두고, 겹쳐 온 푸시도 그 뒤에 띄우지 않는다", () => {
    const content = source("NotificationContent.kt");
    expect(content).toContain("if (storage.showsContent) return copy");
    expect(content).toMatch(
      /synchronized\(sessionLock\) \{[\s\S]*storage\.showsContent = shown\n\s+if \(!shown\) \{[\s\S]*manager\.cancel\(it\.tag, it\.id\)[\s\S]*ACTION_CONTENT_CHANGED\)\n\s+RakazoCallService\.redraw\(\)/,
    );
    // 다시 그린 작업 표시를 메일 대기 표시로 덮지 않는다.
    expect(source("RakazoNotificationService.kt")).toMatch(
      /ACTION_CONTENT_CHANGED\) redrawn = redrawLive\(\)[\s\S]*if \(!redrawn && mail\.activeStream\(\) != null && !showMailStandby\(\)\)/,
    );
    expect(source("SenderPush.kt")).toMatch(/synchronized\(sessionLock\) \{\s+post\(/);
  });
});
