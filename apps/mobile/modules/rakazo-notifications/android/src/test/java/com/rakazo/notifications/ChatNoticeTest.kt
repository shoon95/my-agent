package com.rakazo.notifications

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class ChatNoticeTest {
  private val bot = NotificationSender("bot", "축구")

  private fun heading(title: String) = ChatNotice.heading(NotificationCopy(title, "글", Channels.MESSAGES, bot))

  @Test
  fun `답장에는 봇 이름만 보이고, 그룹 이름과 도움이 필요한 까닭은 따로 보인다`() {
    assertEquals(null, heading("축구"))
    assertEquals("주말 모임", heading("주말 모임"))
    assertEquals("축구에 문제가 생겼어요", heading("축구에 문제가 생겼어요"))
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

  @Test
  fun `얼굴은 받지 못해도 10분 동안 다시 묻지 않는다`() {
    var now = 0L
    var asked = 0
    var face: String? = null
    val portraits = Portraits({ now }) { asked++; face ?: error("연결 끊김") }
    portraits.load("bot")
    face = "AAAA"
    portraits.load("bot")
    assertEquals("" to 1, portraits.known("bot") to asked)
    now = 10 * 60_000L
    portraits.load("bot")
    assertEquals("AAAA" to 2, portraits.known("bot") to asked)
    assertEquals("", portraits.known("모르는 봇"))
  }
}
