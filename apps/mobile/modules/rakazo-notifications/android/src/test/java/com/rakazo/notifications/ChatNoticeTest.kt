package com.rakazo.notifications

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class ChatNoticeTest {
  private fun line(title: String, sender: NotificationSender? = NotificationSender("bot", "축구")) =
    ChatNotice.line(NotificationCopy(title, "글", Channels.MESSAGES, sender))

  @Test
  fun `제목에 봇 이름이 없는 그룹에서만 글 앞에 이름을 둔다`() {
    assertEquals("글", line("축구"))
    assertEquals("축구: 글", line("주말 모임"))
    assertEquals("글", line("축구에 문제가 생겼어요"))
    assertEquals("글", line("새 메시지", sender = null))
  }

  @Test
  fun `푸시의 영어 완료 제목은 봇 이름으로 바꾸고 다른 제목은 둔다`() {
    fun title(sent: String) = SenderPush.copy(
      JSONObject(mapOf("notificationTitle" to sent, "kind" to "completion", "sender" to mapOf("botId" to "bot", "name" to "축구"))),
    ).title
    assertEquals("축구", title("축구 finished"))
    assertEquals("축구 failed", title("축구 failed"))
    assertEquals("주말 모임", title("주말 모임"))
  }
}
