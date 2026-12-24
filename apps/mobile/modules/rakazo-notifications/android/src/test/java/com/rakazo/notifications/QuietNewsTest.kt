package com.rakazo.notifications

import java.io.IOException
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

/** 서버와 폰을 가상 시계로 돌린다. 시각은 따로 적지 않으면 서울이고, 방해 금지는 23:00~07:00이다. */
class QuietNewsTest {
  private val night = QuietHours(23 * 60, 7 * 60, "Asia/Seoul")

  @Test
  fun `밤에 온 답과 실패와 확인 요청은 띄우지 않고, 끝나면 대화 수로 한 번 알린다`() {
    val phone = Phone(night)
    phone.poll("22T22:59", row("evening", "22T22:58"))
    assertEquals(listOf("evening"), phone.shown)

    phone.poll("22T23:00", row("reply", "22T23:00"))
    phone.poll("23T00:30", row("failure", "23T00:30", status = "failed"))
    phone.poll("23T03:00", row("question", "23T03:00", status = "waiting_input"))
    phone.poll("23T03:10", row("again", "23T03:10", chat = "reply"))
    phone.poll("23T06:59", row("last", "23T06:59"))
    assertEquals(listOf("evening"), phone.shown)
    assertEquals(at("23T07:00"), phone.wakeAt)

    // 이미 센 대화가 확인도 묻고 있다.
    phone.server["확인"] = row("ask", "23T02:00", status = "waiting_input", chat = "reply")
    phone.wakeUp("23T07:01")
    // 답을 기다리는 대화를 연다.
    assertEquals(listOf("evening", "묶음 4: question"), phone.shown)
    phone.wakeUp("23T07:20")
    phone.poll("23T07:30", row("morning", "23T07:29"))
    assertEquals(listOf("evening", "묶음 4: question", "morning"), phone.shown)
  }

  @Test
  fun `앱이 꺼졌다 켜져도 미룬 것을 잃지 않고, 알린 것을 또 알리지 않는다`() {
    val phone = Phone(night)
    phone.poll("23T02:00", row("question", "23T02:00", status = "waiting_input"))
    phone.restart()
    phone.poll("23T02:10")
    phone.restart()
    phone.wakeUp("23T07:01")
    assertEquals(listOf("묶음 1: question"), phone.shown)
    // 아직 답하지 않아 앱을 켤 때마다 목록에 다시 나온다.
    for (time in listOf("23T09:00", "23T23:30", "24T09:00")) {
      phone.restart()
      phone.poll(time)
      phone.wakeUp(time)
    }
    assertEquals(listOf("묶음 1: question"), phone.shown)

    // 낮에 답했고, 이어서 돈 같은 작업이 다음 밤에 끝났다.
    phone.poll("25T02:00", row("question", "25T02:00"))
    phone.wakeUp("25T07:01")
    assertEquals(listOf("묶음 1: question", "묶음 1: question"), phone.shown)
  }

  @Test
  fun `밤사이 읽었거나 알림을 끈 대화는 세지 않고, 남은 것이 없으면 알리지 않는다`() {
    val phone = Phone(night)
    phone.poll("23T01:00", row("read", "23T01:00"), row("muted", "23T01:00"), row("left", "23T01:00"))
    phone.server["read"] = row("read", "23T01:00", unread = false)
    phone.server["muted"] = row("muted", "23T01:00", notify = false)
    phone.wakeUp("23T07:01")
    assertEquals(listOf("묶음 1: left"), phone.shown)

    phone.poll("24T01:00", row("next", "24T01:00"))
    phone.server["next"] = row("next", "24T01:00", unread = false)
    phone.wakeUp("24T07:01")
    assertEquals(listOf("묶음 1: left"), phone.shown)
  }

  @Test
  fun `서버의 묶음 푸시가 먼저 오면 폰은 알리지 않고, 나중에 오면 폰의 묶음을 거둔다`() {
    val phone = Phone(night)
    phone.poll("23T01:00", row("reply", "23T01:00"))
    phone.now = at("23T07:00")
    phone.news.pushed()
    phone.wakeUp("23T07:01")
    // 푸시 뒤에야 목록에서 본 밤의 일도 그 푸시에 들어 있었다. 끝난 뒤의 일은 따로 알린다.
    phone.poll("23T07:02", row("late", "23T06:59"), row("day", "23T07:01"))
    phone.wakeUp("23T07:10")
    assertEquals(listOf("day"), phone.shown)

    phone.poll("24T01:00", row("next", "24T01:00"))
    phone.wakeUp("24T07:01")
    assertEquals(listOf("day", "묶음 1: next"), phone.shown)
    phone.news.pushed()
    assertEquals(listOf("day"), phone.shown)

    // 폰이 서버에 묻는 사이에 왔다.
    phone.poll("25T01:00", row("last", "25T01:00"))
    phone.duringAsk = { phone.news.pushed() }
    phone.wakeUp("25T07:01")
    assertEquals(listOf("day"), phone.shown)
    phone.duringAsk = {}

    // 아침의 푸시가 늦어 다음 밤에 왔다.
    phone.poll("26T01:00", row("tonight", "26T01:00"))
    phone.news.pushed()
    phone.wakeUp("26T07:01")
    assertEquals(listOf("day", "묶음 1: tonight"), phone.shown)
  }

  @Test
  fun `묻는 사이 로그아웃하면 알리지 않는다`() {
    val phone = Phone(night)
    phone.poll("23T01:00", row("reply", "23T01:00"))
    phone.duringAsk = { phone.held = HeldNews() }
    phone.wakeUp("23T07:01")
    assertEquals(emptyList<String>(), phone.shown)
    // 그새 들어온 다른 계정도 같은 그룹의 답을 미뤘다.
    phone.poll("24T01:00", row("group", "24T01:00"))
    phone.duringAsk = { phone.session++ }
    phone.wakeUp("24T07:01")
    assertEquals(emptyList<String>(), phone.shown)
    // 앞 계정의 바뀐 방해 금지로 새 계정의 알릴 때를 옮기지도 않는다.
    phone.poll("25T01:00", row("group", "25T01:00"))
    phone.hours = QuietHours(23 * 60, 9 * 60, "Asia/Seoul")
    phone.wakeUp("25T07:01")
    assertEquals(null, phone.wakeAt)
  }

  @Test
  fun `방해 금지 직전에 푸시로 뜬 것은 아침에 또 알리지 않는다`() {
    val phone = Phone(night)
    phone.pushes += "question"
    phone.poll("22T23:00", row("question", "22T22:59", status = "waiting_input"))
    phone.wakeUp("23T07:01")
    assertEquals(emptyList<String>(), phone.shown)
  }

  @Test
  fun `끊겼던 폰이 아침에 받은 밤의 일은 묶고, 서버에 묻지 못하면 다시 묻는다`() {
    val phone = Phone(night)
    phone.poll("23T08:00", row("one", "23T02:00"), row("two", "23T05:00"), row("day", "23T07:50"))
    assertEquals(listOf("day"), phone.shown)
    assertEquals(at("23T08:00"), phone.wakeAt)

    phone.offline = true
    assertThrows(IOException::class.java) { phone.wakeUp("23T08:01") }
    phone.offline = false
    phone.wakeUp("23T09:00")
    assertEquals(listOf("day", "묶음 2: two"), phone.shown)
  }

  @Test
  fun `밤중에 끊겨 못 본 것도 같은 묶음에 세고, 지난밤들의 것은 세지 않는다`() {
    val phone = Phone(night)
    phone.poll("23T01:00", row("seen", "23T01:00"))
    val missed = row("missed", "23T05:00")
    phone.server["missed"] = missed
    // 며칠 전에 이미 떴지만 아직 안 읽었다.
    phone.server["old"] = row("old", "20T02:00")
    phone.wakeUp("23T07:01")
    assertEquals(listOf("묶음 2: missed"), phone.shown)
    phone.poll("23T07:02", missed)
    phone.wakeUp("23T07:10")
    assertEquals(listOf("묶음 2: missed"), phone.shown)
  }

  @Test
  fun `밤의 답을 다른 기기에서 읽은 대화에 새 답이 와서 떴으면 또 알리지 않는다`() {
    val phone = Phone(night)
    phone.poll("22T22:50", row("left", "22T22:50", status = "waiting_input"))
    phone.poll("23T01:00", *listOf("one", "two").map { row("night-$it", "23T01:00", chat = it) }.toTypedArray())
    // 초저녁의 질문은 떠 있지만, 그 작업이 밤에 끝난 것은 아직 알리지 않았다.
    phone.poll("23T01:10", row("left", "23T01:10"))
    phone.poll("23T07:00", row("morning", "23T07:00", chat = "one"))
    phone.poll("23T07:00", row("question", "23T07:00", status = "waiting_input", chat = "two"))
    phone.wakeUp("23T07:01")
    assertEquals(listOf("left", "morning", "question", "묶음 1: left"), phone.shown)
  }

  @Test
  fun `밤에 읽고 답하지 않은 질문은 그 대화에 새 답이 와도 묶음에 다시 세지 않는다`() {
    val phone = Phone(night)
    fun ask(time: String, read: Boolean = false) =
      row("ask", time, status = "waiting_input", chat = "group") + mapOf("waitingMessageId" to time, "read" to read)
    phone.poll("23T01:00", ask("23T01:00"))
    phone.poll("23T07:00", row("morning", "23T07:00", chat = "group"))
    phone.server["확인"] = ask("23T01:00", read = true)
    phone.wakeUp("23T07:01")
    assertEquals(listOf("morning"), phone.shown)

    // 읽지 않은 질문은 센다.
    phone.poll("24T01:00", ask("24T01:00"))
    phone.server.remove("확인")
    phone.wakeUp("24T07:01")
    assertEquals(listOf("morning", "묶음 1: group"), phone.shown)
  }

  @Test
  fun `폰이 알리지 않는 종류의 일은 묶음에도 세지 않는다`() {
    val phone = Phone(night)
    phone.settings = NotificationSettings(scheduledTasks = false)
    phone.poll("23T01:00", row("reply", "23T01:00"))
    phone.server["reply"] = row("later", "23T05:00", chat = "reply", trigger = "routine")
    phone.server["routine"] = row("routine", "23T05:00", trigger = "routine")
    phone.server["bots"] = row("bots", "23T05:00", trigger = "bot_message")
    phone.server["stopped"] = row("stopped", "23T05:00", status = "cancelled")
    phone.wakeUp("23T07:01")
    assertEquals(listOf("묶음 1: reply"), phone.shown)
  }

  @Test
  fun `묻는 사이 방해 금지가 다시 시작하면 다음에 알린다`() {
    val phone = Phone(night)
    phone.poll("23T01:00", row("reply", "23T01:00"))
    phone.duringAsk = { phone.now = at("23T23:00") }
    phone.wakeUp("23T22:59")
    assertEquals(emptyList<String>(), phone.shown)
    assertEquals(at("24T07:00"), phone.wakeAt)
  }

  @Test
  fun `방해 금지 시간을 바꾸면 알릴 때도 바뀐다`() {
    val phone = Phone(night)
    phone.poll("23T01:00", row("reply", "23T01:00"))
    // 폰이 쉬는 동안 다른 기기에서 9시로 늦췄다.
    phone.hours = night.copy(end = 9 * 60)
    phone.wakeUp("23T07:01")
    assertEquals(at("23T09:00"), phone.wakeAt)
    phone.hours = night.copy(end = 8 * 60)
    phone.poll("23T07:30")
    assertEquals(at("23T08:00"), phone.wakeAt)
    // 껐다. 그 뒤의 폴링은 곧 돌 작업을 뒤로 밀지 않는다.
    phone.hours = null
    phone.poll("23T07:40")
    phone.poll("23T07:41")
    assertEquals(at("23T07:40"), phone.wakeAt)
    assertEquals(emptyList<String>(), phone.shown)
    phone.wakeUp("23T07:42")
    assertEquals(listOf("묶음 1: reply"), phone.shown)
  }

  @Test
  fun `시간대가 바뀌면 새 시간대의 밤을 따른다`() {
    val phone = Phone(night)
    phone.poll("23T01:00", row("seoul", "23T01:00"))
    // 뉴욕은 오전 11시 1분이다.
    phone.hours = night.copy(timezone = "America/New_York")
    phone.poll("23T01:01", row("noon", "23T01:01"))
    phone.wakeUp("23T01:02")
    assertEquals(listOf("noon", "묶음 1: seoul"), phone.shown)
    phone.poll("23T14:00", row("new-york", "23T14:00"))
    assertEquals(Instant.parse("2026-12-23T12:00:00Z").toEpochMilli(), phone.wakeAt)
  }

  @Test
  fun `시계가 바뀌는 밤에도 한 번 알린다`() {
    val newYork = ZoneId.of("America/New_York")
    for ((evening, morning) in listOf("2026-03-07" to "2026-03-08", "2026-10-31" to "2026-11-01")) {
      fun local(text: String) = LocalDateTime.parse(text).atZone(newYork).toInstant().toEpochMilli()
      val phone = Phone(night.copy(timezone = newYork.id))
      phone.poll(local("${evening}T23:30"), row("reply", local("${evening}T23:30")))
      assertEquals(local("${morning}T07:00"), phone.wakeAt)
      phone.poll(local("${morning}T06:59"), row("early", local("${morning}T06:59")))
      phone.wakeUp(local("${morning}T07:01"))
      assertEquals(listOf("묶음 2: early"), phone.shown)
    }
  }

  @Test
  fun `방해 금지 시간이 없거나 모르는 옛 서버에서는 전처럼 바로 뜬다`() {
    val phone = Phone(null)
    phone.poll("23T02:00", row("reply", "23T02:00"), row("failure", "23T02:00", status = "failed"))
    assertEquals(setOf("reply", "failure"), phone.shown.toSet())
    assertNull(phone.wakeAt)
  }

  @Test
  fun `나간 스페이스는 건너뛰고, 묻는 사이에 새로 미룬 대화는 남긴다`() {
    val phone = Phone(night)
    phone.poll("23T01:00", row("reply", "23T01:00"))
    phone.held = phone.held.copy(chats = phone.held.chats + ("gone" to "left-space"))
    phone.duringAsk = { phone.held = phone.held.copy(chats = phone.held.chats + ("new" to "space")) }
    phone.wakeUp("23T07:01")
    assertEquals(listOf("묶음 1: reply"), phone.shown)
    assertEquals(mapOf("new" to "space"), phone.held.chats)
    assertEquals(at("23T07:01"), phone.wakeAt)
  }

  /** `at`은 서울의 2026년 12월 날짜와 시각이다. 대화마다 끝난 작업 하나와 도는 작업을 서버가 준다. */
  private fun at(text: String) = Instant.parse("2026-12-${text}:00Z").toEpochMilli() - 9 * 3_600_000L

  private fun row(
    id: String,
    at: String,
    status: String = "completed",
    chat: String = id,
    unread: Boolean = true,
    notify: Boolean = true,
    trigger: String = "user",
  ) = row(id, at(at), status, chat, unread, notify, trigger)

  private fun row(
    id: String,
    at: Long,
    status: String = "completed",
    chat: String = id,
    unread: Boolean = true,
    notify: Boolean = true,
    trigger: String = "user",
  ): Map<String, Any> = mapOf(
    "runId" to id,
    "botId" to "bot",
    "botName" to "Bot",
    "threadId" to chat,
    "status" to status,
    "trigger" to trigger,
    "notificationsEnabled" to notify,
    "unread" to unread,
    "updatedAt" to Instant.ofEpochMilli(at).toString().replace(Regex("(:\\d\\d)Z$"), "$1.000Z"),
  )

  /** 폰 한 대와 그 서버. [saved]와 [seen]만 앱이 꺼져도 남는다. */
  private inner class Phone(var hours: QuietHours?) : QuietPhone {
    val server = mutableMapOf<String, Map<String, Any>>()
    val shown = mutableListOf<String>()
    val pushes = mutableSetOf<String>()
    private val notices = mutableSetOf<String>()
    var wakeAt: Long? = null
    var offline = false
    var duringAsk = {}
    override var settings = NotificationSettings()
    override var session = 0L
    private var saved: String? = null
    private val seen = mutableSetOf<String>()
    private var completions = PollCompletions(seen)
    private val questions = PollQuestions()
    val news = QuietNews(this)

    override var now = 0L
    override var held: HeldNews
      get() = HeldNews.read(saved)
      set(value) { saved = value.json() }
    override val pendingEnd get() = wakeAt
    override fun wake(end: Long) { wakeAt = end }
    override fun shows(run: RunRecord) = run.runId in pushes || run.notice in notices
    override fun showSummary(unread: List<RunRecord>) {
      check(Thread.holdsLock(sessionLock)) { "로그아웃과 겹친다" }
      shown += "묶음 ${unread.size}: ${unread.first().threadId}"
    }
    override fun clearSummary() { shown.removeAll { it.startsWith("묶음") } }

    override fun runs(spaceId: String, filter: String): RunPage {
      if (offline) throw IOException()
      if (spaceId != "space") throw ApiException(403)
      duringAsk()
      val rows = server.values.filter { (it["status"] == "waiting_input") == (filter == "active") }
      val zoned = hours?.let { mapOf("start" to it.start, "end" to it.end, "timezone" to it.timezone) }
      return runPage(JSONObject(mapOf("runs" to rows, "quietHours" to zoned)), spaceId)
    }

    fun restart() {
      completions = PollCompletions(seen)
      questions.reset()
    }

    fun poll(time: String, vararg rows: Map<String, Any>) = poll(at(time), *rows)

    /** 서비스의 한 바퀴. */
    fun poll(time: Long, vararg rows: Map<String, Any>) {
      now = time
      rows.forEach { server[it["threadId"] as String] = it }
      val page = runs("space", "recent")
      val post = { run: RunRecord ->
        if (!news.hold(run, page.quietHours)) {
          shown += run.runId
          notices += run.notice
        }
      }
      val replies = completions.prepare(page.runs, true, settings, { false }, post)
      news.follow(page.quietHours)
      questions.fresh(runs("space", "active").runs, settings).forEach(post)
      replies.forEach { completions.complete(it, alreadyPosted = { false }) { post(it) } }
    }

    fun wakeUp(time: String) = wakeUp(at(time))

    fun wakeUp(time: Long) {
      now = time
      val end = wakeAt ?: return
      check(end <= now) { "아직 돌 때가 아니다" }
      news.tell()
      // 도는 동안 새로 걸었으면 그것이 남는다.
      if (wakeAt == end) wakeAt = null
    }
  }
}
