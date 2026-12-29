package com.rakazo.notifications

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class NotificationCopyTest {
  private fun reply(group: String?, trigger: String = "user"): NotificationCopy =
    replyCopy(RunRecord("run", "space", "bot", "축구", group?.let { "group" }, group, "thread", null, "completed", "", trigger, true), "글")

  @Test
  fun `답장에는 봇 이름만 보이고, 그룹이면 그룹 이름 아래에 누가 답했는지 보인다`() {
    assertEquals(NotificationCopy("축구", "글", Channels.MESSAGES), reply(null))
    assertEquals(NotificationCopy("주말 축구 모임", "축구: 글", Channels.MESSAGES), reply("주말 축구 모임"))
    assertEquals(NotificationCopy("축구", "글", Channels.SCHEDULED), reply(null, trigger = "routine"))
  }

  @Test
  fun `푸시의 영어 완료 제목은 봇 이름으로 바꾸고 다른 제목은 둔다`() {
    fun title(sent: String, name: String = "축구") = SenderPush.copy(
      JSONObject(mapOf("notificationTitle" to sent, "kind" to "completion", "sender" to mapOf("botId" to "bot", "name" to name))),
    ).title
    assertEquals("축구", title("축구 finished"))
    assertEquals("⚽", title("Bot finished", name = "⚽"))
    assertEquals("축구 failed", title("축구 failed"))
    assertEquals("주말 모임", title("주말 모임"))
  }
}
