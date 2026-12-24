package com.rakazo.notifications

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RunNewsTest {
  private val one = "600efd42-0210-4afa-b396-e6dac6b0ba97"
  private val two = "0d1c1f0e-2b7a-4c55-9d43-6a1f0c9b7e21"
  private val stream = Job()
  private val news = RunNews()

  private fun CoroutineScope.idle(): Deferred<Boolean> =
    async(start = CoroutineStart.UNDISPATCHED) { news.await(stream) { true } }

  @Test
  fun `번호만 읽고, 이 종류를 모르는 옛 앱은 같은 줄을 지나친다`() {
    assertEquals(one, RunNews.id("data: runs:$one"))
    for (line in listOf("data: $one", "data: runs:clear", "data: runs:", "data: runs:$one extra", "data: morning:$one", "runs:$one")) {
      assertNull(line, RunNews.id(line))
    }
    assertNull(NoticeSignal.parse("data: runs:$one"))
    assertNull(MailWire.event("data: runs:$one"))
    assertNull(MailWire.request("data: runs:$one"))
  }

  @Test
  fun `쉬는 동안 새 번호가 오면 한 번 확인하고, 다시 이어질 때 온 같은 번호에는 그대로 쉰다`() = runBlocking {
    val idle = idle()
    assertTrue(idle.isActive)
    news.hear(one)
    assertTrue(idle.await())
    val again = idle()
    news.hear(one)
    yield()
    assertTrue(again.isActive)
    news.hear(two)
    assertTrue(again.await())
    stream.cancel()
  }

  @Test
  fun `목록을 읽기 전에 온 신호는 그 확인이 보고, 읽는 사이에 온 신호는 몇이든 한 번 더 확인한다`() = runBlocking {
    news.hear(one)
    news.checking()
    val idle = idle()
    assertTrue(idle.isActive)
    idle.cancelAndJoin()

    news.checking()
    news.hear(two)
    news.hear(one)
    assertTrue(idle().await())
    val rest = idle()
    assertTrue(rest.isActive)
    rest.cancelAndJoin()
    stream.cancel()
  }

  @Test
  fun `듣기가 끝나면 다시 확인하지 않고, 확인을 새로 시작해도 듣기는 이어진다`() = runBlocking {
    idle().cancelAndJoin()
    assertTrue(stream.isActive)
    val idle = idle()
    stream.complete()
    assertFalse(idle.await())
    assertFalse(news.await(stream) { error("끝난 듣기") })
    assertFalse(news.await(null) { error("듣지 않는 폰") })
  }

  @Test
  fun `표시를 남길 수 없으면 신호를 기다리지 않는다`() = runBlocking {
    val denied = launch(start = CoroutineStart.UNDISPATCHED) { assertFalse(news.await(stream) { false }) }
    assertFalse(denied.isActive)
    stream.cancel()
  }
}
