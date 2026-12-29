package com.rakazo.notifications

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import java.util.concurrent.CountDownLatch
import kotlin.concurrent.thread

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

  @Test
  fun `얼굴은 받지 못해도 10분 동안 다시 묻지 않는다`() {
    var now = 0L
    var asked = 0
    var face: String? = null
    val portraits = Portraits { now }
    fun load() = portraits.load("bot") { asked++; face ?: error("연결 끊김") }
    load()
    face = "AAAA"
    load()
    assertEquals("" to 1, portraits.known("bot") to asked)
    now = 10 * 60_000L
    load()
    assertEquals("AAAA" to 2, portraits.known("bot") to asked)
    assertEquals("", portraits.known("모르는 봇"))
  }

  @Test(timeout = 5_000)
  fun `얼굴을 받는 동안에도 알림은 기다리지 않는다`() {
    val portraits = Portraits()
    val fetching = CountDownLatch(1)
    val answer = CountDownLatch(1)
    val loader = thread { portraits.load("bot") { fetching.countDown(); answer.await(); "AAAA" } }
    fetching.await()
    assertEquals("", portraits.known("bot"))
    answer.countDown()
    loader.join()
    assertEquals("AAAA", portraits.known("bot"))
  }
}
