package com.rakazo.notifications

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue

class PersonalMailTest {
  @Test fun idlePollingWaitsOnlyForAnEnabledMailStream() = runBlocking {
    val stream = Job()
    var standby = 0
    val idle = launch(start = CoroutineStart.UNDISPATCHED) {
      waitForMailWhenIdle(stream) { standby++; true }
    }
    assertTrue(idle.isActive)
    assertEquals(1, standby)
    stream.complete()
    idle.join()
    assertTrue(idle.isCompleted)
    waitForMailWhenIdle(stream) { error("끝난 메일 수신") }
    waitForMailWhenIdle(null) { error("메일 알림 비활성") }
  }

  @Test fun replacingPollDoesNotCancelMailAndDeniedStandbyDoesNotWait() = runBlocking {
    val stream = Job()
    val idle = launch(start = CoroutineStart.UNDISPATCHED) {
      waitForMailWhenIdle(stream) { true }
    }
    idle.cancel()
    idle.join()
    assertTrue(stream.isActive)
    val denied = launch(start = CoroutineStart.UNDISPATCHED) {
      waitForMailWhenIdle(stream) { false }
    }
    assertFalse(denied.isActive)
    stream.cancel()
  }

  @Test fun receivesOnlyContentFreeIdsOrReset() {
    val id = "600efd42-0210-4afa-b396-e6dac6b0ba97"
    assertEquals(id, MailWire.event("data: $id"))
    assertEquals("clear", MailWire.event("data: clear"))
    for (line in listOf(": ping", "event: mail", "data: subject", "data: $id extra", "data: https://example.invalid/", "data: {\"title\":\"test\"}", "data: $id\n", "data: ")) {
      assertNull(MailWire.event(line))
    }
  }

  @Test fun passwordRequestsAreSeparateFromNoticesAndNeedAnExactId() {
    val id = "600efd42-0210-4afa-b396-e6dac6b0ba97"
    assertEquals(id, MailWire.request("data: key:$id"))
    assertNull(MailWire.event("data: key:$id"))
    for (line in listOf("data: $id", "data: clear", "data: key:", "data: key:$id extra", "data: key:https://example.invalid/", "key:$id")) {
      assertNull(MailWire.request(line))
    }
  }

  @Test fun loanCarriesOnlyTheRequestAndPassword() {
    val sent = org.json.JSONObject(MailWire.loan("request-id", "phoneOnlySecret"))
    assertEquals(setOf("action", "request", "password"), sent.keys().asSequence().toSet())
    assertEquals("lendMail", sent.getString("action"))
    assertEquals("request-id", sent.getString("request"))
    assertEquals("phoneOnlySecret", sent.getString("password"))
  }

  @Test fun onlyADeliveredOrFinishedRequestIsSettled() {
    assertTrue(MailWire.settled(200))
    assertTrue(MailWire.settled(400))
    for (status in listOf(302, 401, 403, 500, 502)) assertFalse(MailWire.settled(status))
  }

  @Test fun aSignedInPhoneListensWithoutMailAlerts() {
    fun listens(vararg saved: Pair<String, String>, notifies: Boolean = true) =
      ListenReason.of("this account", notifies) { mapOf(*saved)[it] }
    val member = "member" to "this account"
    val keeper = "keeper" to "this account"
    assertEquals(ListenReason.MEMBER, listens(member))
    assertEquals(ListenReason.KEEPER, listens(member, keeper))
    assertEquals(ListenReason.ALERTS, listens(member, keeper, "active" to "this account"))
    // 로그아웃하면 저장한 것이 모두 지워진다. 다른 계정이나 서버에서 저장한 것은 쓰지 않는다.
    assertNull(listens())
    assertNull(listens("member" to "other account", "active" to "other account"))
    assertNull(ListenReason.of("", true) { "" })
    // 알림이 막힌 폰은 비밀번호를 맡았을 때만 듣는다.
    assertNull(listens(member, notifies = false))
    assertEquals(ListenReason.KEEPER, listens(member, keeper, notifies = false))
  }

  @Test fun onlyARefusalStopsReconnecting() {
    for (status in listOf(401, 403, 404)) assertTrue(MailWire.refused(status))
    for (status in listOf(200, 302, 429, 500, 502, 503)) assertFalse(MailWire.refused(status))
  }
}
