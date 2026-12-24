package com.rakazo.notifications

import android.app.Notification
import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
import java.lang.reflect.Proxy
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NotificationContentTest {
  private fun phone(saved: (key: String, default: Any?) -> Any?): Context = object : ContextWrapper(null) {
    override fun getSharedPreferences(name: String, mode: Int) =
      Proxy.newProxyInstance(javaClass.classLoader, arrayOf(SharedPreferences::class.java)) { _, _, args ->
        saved(args[0] as String, args[1])
      } as SharedPreferences
  }

  private fun words(channel: String) =
    NotificationCopy("비밀봇이 비밀그룹에서 답장함", "월급 이야기", channel, NotificationSender("bot", "비밀봇", "AAAA")).hidden { "$it" }

  @Test
  fun `가린 알림에는 종류를 알리는 정해진 말만 남는다`() {
    for ((channel, title) in listOf(
      Channels.MESSAGES to R.string.rakazo_hidden_message,
      Channels.SCHEDULED to R.string.rakazo_channel_scheduled,
      Channels.ATTENTION to R.string.rakazo_channel_attention,
      Channels.LIVE to R.string.rakazo_live_working,
    )) {
      assertEquals(NotificationCopy("$title", "${R.string.rakazo_hidden_open}", channel, sender = null), words(channel))
    }
  }

  @Test
  fun `푸시에서 보낸 이와 종류를 읽고, 이름이 없으면 보낸 이를 넣지 않는다`() {
    fun push(kind: String, sender: Any) =
      SenderPush.copy(JSONObject(mapOf("notificationTitle" to "제목", "notificationBody" to "글", "kind" to kind, "sender" to sender)))
    val named = mapOf("botId" to "bot", "name" to "비밀봇", "avatar" to "AAAA")
    assertEquals(NotificationCopy("제목", "글", Channels.MESSAGES, NotificationSender("bot", "비밀봇", "AAAA")), push("completion", named))
    for (kind in listOf("help", "takeover", "failure")) assertEquals(Channels.ATTENTION, push(kind, named).channel)
    assertEquals("비밀봇", push("message", mapOf("name" to "비밀봇")).sender?.id)
    assertEquals(null, push("message", mapOf("botId" to "bot")).sender)
  }

  @Test
  fun `처음에는 내용을 보이고, 저장된 값을 읽지 못하면 가린다`() {
    assertTrue(NotificationStorage(phone { _, default -> default }).showsContent)
    assertFalse(NotificationStorage(phone { key, default -> if (key == "shows_content") false else default }).showsContent)
    assertFalse(NotificationStorage(phone { _, _ -> error("읽을 수 없음") }).showsContent)
  }

  @Test
  fun `가릴 때 정해진 말만 쓰는 비서의 알림과 전화는 두고 나머지는 거둔다`() {
    assertFalse(mayCarryContent("personal.mail", null))
    assertFalse(mayCarryContent("personal.notice", null))
    assertFalse(mayCarryContent(null, Notification.CATEGORY_CALL))
    assertTrue(mayCarryContent(null, Notification.CATEGORY_MESSAGE))
    assertTrue(mayCarryContent("expo가 그린 알림", null))
  }
}
