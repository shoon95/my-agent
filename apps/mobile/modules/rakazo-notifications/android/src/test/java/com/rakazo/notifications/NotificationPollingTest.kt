package com.rakazo.notifications

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.URLEncoder

class NotificationPollingTest {
  @Test
  fun `restart retains a reply missing from the next full recent page and posts it once`() {
    val seen = mutableSetOf<String>()
    val completions = PollCompletions(seen)
    val reply = run("reply")
    assertEquals(listOf(reply), completions.page(listOf(reply)))
    // No completion: the old job is still fetching when the next generation polls.
    val nextPage = (1..20).map { run("new-$it") }
    val pending = completions.page(nextPage)
    assertTrue("the replacement poller must retain the displaced reply", reply in pending)
    assertFalse("reply" in seen)
    var notifications = 0
    completions.complete(reply, alreadyPosted = { false }) {
      assertFalse("reply" in seen)
      notifications++
    }
    assertTrue("reply" in seen)
    assertFalse(reply in completions.page(nextPage))
    completions.complete(reply, alreadyPosted = { false }) { notifications++ }
    assertEquals(1, notifications)
  }

  @Test
  fun `active notification after process death suppresses another alert and records the run seen`() {
    val seen = mutableSetOf<String>()
    val completions = PollCompletions(seen)
    val reply = run("reply")
    completions.page(listOf(reply))
    var notifications = 0
    completions.complete(reply, alreadyPosted = { true }) { notifications++ }
    assertEquals(0, notifications)
    assertTrue("reply" in seen)
    assertTrue(completions.page(listOf(reply)).isEmpty())
  }

  @Test
  fun `pending replies are bounded and the oldest is skipped on overflow`() {
    val seen = mutableSetOf<String>()
    val completions = PollCompletions(seen)
    val replies = (1..101).map { run("reply-$it") }
    var pending = emptyList<RunRecord>()
    for (reply in replies) pending = completions.page(listOf(reply))
    assertEquals(100, pending.size)
    assertFalse(replies.first() in pending)
    assertTrue(replies.last() in pending)
    var notifications = 0
    completions.complete(replies.first(), alreadyPosted = { false }) { notifications++ }
    assertEquals(0, notifications)
  }

  @Test
  fun `pending replies stay in the same session and clear on each session boundary`() {
    val changes = listOf(
      listOf("https://other.test", "space", "token", "0"),
      listOf("https://example.test", "other-space", "token", "0"),
      listOf("https://example.test", "space", "other-token", "0"),
      listOf("https://example.test", "space", "token", "1"),
    )
    for ((endpoint, spaceId, token, epoch) in changes) {
      val completions = PollCompletions(mutableSetOf())
      completions.useSession("https://example.test", "space", "token", 0)
      val reply = run("reply")
      completions.page(listOf(reply))
      completions.useSession("https://example.test", "space", "token", 0)
      assertEquals(listOf(reply), completions.page(emptyList()))
      completions.useSession(endpoint, spaceId, token, epoch.toLong())
      assertTrue(completions.page(emptyList()).isEmpty())
    }
  }

  @Test
  fun `history seeding suppresses old replies and pending replies honour settings and open threads`() {
    val settings = listOf(
      NotificationSettings(messages = false) to run("message"),
      NotificationSettings(scheduledTasks = false) to run("routine").copy(trigger = "routine"),
    )
    for ((disabled, reply) in settings) {
      val seen = mutableSetOf<String>()
      val completions = PollCompletions(seen)
      assertTrue(completions.page(listOf(reply), seeded = false).isEmpty())
      assertTrue(completions.page(listOf(reply)).isEmpty())
      assertTrue(reply.runId in seen)
      val pending = reply.copy(runId = "new")
      completions.page(listOf(pending))
      assertTrue(completions.page(listOf(pending), settings = disabled).isEmpty())
      assertTrue("new" in seen)
      val open = reply.copy(runId = "open")
      completions.page(listOf(open))
      assertTrue(completions.page(listOf(open), openThreadId = open.threadId).isEmpty())
      assertTrue("open" in seen)
    }
  }

  @Test
  fun `muting drops a pending direct reply missing from recent but preserves groups and other bots`() {
    val seen = mutableSetOf<String>()
    val completions = PollCompletions(seen)
    val direct = run("muted")
    val group = run("group").copy(groupId = "group-1")
    val other = run("other").copy(botId = "other-bot")
    completions.page(listOf(direct, group, other))
    val recent = (1..20).map { run("new-$it").copy(botId = "other-bot") }
    assertTrue(direct in completions.page(recent))

    completions.muteBot("bot") {}
    val afterMute = completions.page(recent)
    assertFalse("the muted reply must be discarded even when absent from recent", direct in afterMute)
    assertTrue(group in afterMute)
    assertTrue(other in afterMute)
    val posted = mutableListOf<String>()
    // The pre-mute fetch may still return with its old RunRecord.
    completions.complete(direct, alreadyPosted = { false }) { posted += direct.runId }
    completions.complete(group, alreadyPosted = { false }) { posted += group.runId }
    completions.complete(other, alreadyPosted = { false }) { posted += other.runId }
    assertEquals(listOf("group", "other"), posted)
  }

  @Test
  fun `muting persists the discarded reply so a restart cannot repost it after unmute`() {
    val seen = mutableSetOf<String>()
    val completions = PollCompletions(seen)
    val history = PollHistoryWrites()
    val writes = mutableListOf<Set<String>>()
    val persistSeen = { history.persistIfChanged(true, seen) { writes.add(it) } }
    val muted = run("muted")
    // The completed run waits for its reply lookup; the poll iteration persisted.
    assertEquals(listOf(muted), completions.page(listOf(muted)))
    persistSeen()

    // The user mutes the bot; the poller can stop before another iteration persists.
    completions.muteBot("bot", persistSeen)

    // A restart rebuilds the seen set from the last persisted snapshot, and the
    // unmuted bot's run returns on the recent page with notificationsEnabled=true.
    val restarted = PollCompletions(mutableSetOf<String>().apply { addAll(writes.last()) })
    assertTrue("restart must keep the muted reply suppressed", restarted.page(listOf(muted)).isEmpty())
    var notifications = 0
    restarted.complete(muted, alreadyPosted = { false }) { notifications++ }
    assertEquals(0, notifications)
  }

  @Test
  fun `a sign-out before the mute leaves the cleared history alone`() {
    // Sign-out clears the stored space id; the old session must not write its seen set back.
    assertFalse(ownsStoredHistory(storedSpaceId = null, sessionSpaceId = "space-1"))
    assertFalse(ownsStoredHistory(storedSpaceId = "space-2", sessionSpaceId = "space-1"))
    assertFalse(ownsStoredHistory(storedSpaceId = null, sessionSpaceId = null))
    assertTrue(ownsStoredHistory(storedSpaceId = "space-1", sessionSpaceId = "space-1"))
  }

  @Test
  fun `muting with no discarded direct reply writes no history`() {
    val completions = PollCompletions(mutableSetOf())
    completions.page(listOf(run("group").copy(groupId = "group-1")))
    var writes = 0
    completions.muteBot("bot") { writes++ }
    assertEquals(0, writes)
  }

  @Test
  fun `failed post keeps the pending reply available outside the recent page`() {
    val seen = mutableSetOf<String>()
    val completions = PollCompletions(seen)
    val reply = run("reply")
    completions.page(listOf(reply))
    assertThrows(IllegalStateException::class.java) {
      completions.complete(reply, alreadyPosted = { false }) { error("notification failed") }
    }
    assertFalse("reply" in seen)
    assertEquals(listOf(reply), completions.page(emptyList()))
    completions.complete(reply, alreadyPosted = { false }) {}
    assertTrue("reply" in seen)
    assertTrue(completions.page(emptyList()).isEmpty())
  }

  @Test
  fun `completion is remembered only after posting and is not handled again`() {
    val seen = mutableSetOf<String>()
    var notifications = 0
    handleUnseenCompletion("reply", seen) {
      assertFalse("reply" in seen)
      notifications++
      true
    }
    assertEquals(setOf("reply"), seen)
    handleUnseenCompletion("reply", seen) { error("already posted") }
    assertEquals(1, notifications)
  }

  @Test
  fun `failed posting leaves the completion unseen`() {
    val seen = mutableSetOf<String>()
    assertThrows(IllegalStateException::class.java) {
      handleUnseenCompletion("reply", seen) { error("notification failed") }
    }
    assertTrue(seen.isEmpty())
    handleUnseenCompletion("reply", seen) { true }
    assertEquals(setOf("reply"), seen)
  }

  @Test
  fun `다른 기기에서 읽은 답은 알리지 않고, 읽음을 모르는 옛 서버의 답은 알린다`() {
    val seen = mutableSetOf<String>()
    val completions = PollCompletions(seen)
    val reply = run("reply")
    assertEquals(listOf(reply), completions.page(listOf(reply)))
    // 답을 읽어 오기 전에 웹에서 읽었다.
    val read = listed("runId" to "reply", "unread" to true, "read" to true)
    assertTrue(completions.page(listOf(read)).isEmpty())
    assertTrue("reply" in seen)
    assertEquals(1, completions.page(listOf(listed("runId" to "old"))).size)
    assertTrue(alerts(read.copy(status = "failed"), NotificationSettings()))
  }

  @Test
  fun `질문은 하나씩 한 번 알리고, 같은 작업이 또 물으면 다시 알린다`() {
    val questions = PollQuestions()
    val settings = NotificationSettings()
    fun ask(message: String, vararg fields: Pair<String, Any?>) =
      listed("status" to "waiting_input", "waitingMessageId" to message, *fields)
    // 앱을 켰을 때 이미 읽고 미뤄 둔 질문은 조용하다. 그 뒤 웹 화면이 읽은 새 질문은 알린다.
    val left = ask("left", "runId" to "other", "read" to true)
    assertEquals(listOf(ask("first")), questions.fresh(listOf(left, ask("first")), settings))
    assertTrue(questions.fresh(listOf(left, ask("first")), settings).isEmpty())
    val second = ask("second", "read" to true)
    assertEquals(listOf(second), questions.fresh(listOf(left, second), settings))
    assertTrue(questions.fresh(listOf(left, second), settings).isEmpty())
    val off = NotificationSettings(needsAttention = false)
    assertTrue(questions.fresh(listOf(ask("third")), off).isEmpty())
    assertTrue(questions.fresh(listOf(ask("third", "notificationsEnabled" to false)), settings).isEmpty())
    questions.reset()
    assertEquals(listOf(ask("first")), questions.fresh(listOf(ask("first")), settings))
  }

  @Test
  fun `an agent-to-agent turn is left to the server push and never posted`() {
    val seen = mutableSetOf<String>()
    val completions = PollCompletions(seen)
    val peer = run("peer").copy(trigger = "bot_message")
    assertTrue(completions.page(listOf(peer)).isEmpty())
    assertTrue("peer" in seen)
  }

  @Test
  fun `deliberately skipped completion is remembered without posting`() {
    val seen = mutableSetOf<String>()
    handleUnseenCompletion("reply", seen) { true }
    assertEquals(setOf("reply"), seen)
    handleUnseenCompletion("reply", seen) { error("already skipped") }
  }

  @Test
  fun `token is loaded once until reset`() {
    val cache = PollTokenCache()
    var reads = 0
    val load = { reads++; "token-$reads" }
    val commit: (() -> Unit) -> Boolean = { it(); true }

    assertEquals("token-1", cache.getOrLoad(load, commit))
    repeat(5) { assertEquals("token-1", cache.getOrLoad(load, commit)) }
    assertEquals(1, reads)
    cache.reset()
    assertEquals("token-2", cache.getOrLoad(load, commit))
    assertEquals(2, reads)
  }

  @Test
  fun `obsolete generation cannot cache a token loaded during reset`() {
    val cache = PollTokenCache()
    assertNull(cache.getOrLoad({ cache.reset(); "obsolete" }) { false })
    assertEquals("current", cache.getOrLoad({ "current" }) { it(); true })
    assertEquals("current", cache.getOrLoad({ error("must reuse token") }) { it(); true })
  }

  @Test
  fun `blank tokens remain cached until reset`() {
    val cache = PollTokenCache()
    assertEquals("", cache.getOrLoad({ "" }) { it(); true })
    assertEquals("", cache.getOrLoad({ error("must reuse blank token") }) { it(); true })
    cache.reset()
    assertEquals("new", cache.getOrLoad({ "new" }) { it(); true })
  }

  @Test
  fun `unchanged history is not rewritten but added and removed runs are`() {
    val history = PollHistoryWrites()
    val writes = mutableListOf<Set<String>>()
    val persist: (Set<String>) -> Unit = { writes.add(it) }

    history.persistIfChanged(false, setOf("a", "b"), persist)
    repeat(5) { history.persistIfChanged(true, setOf("b", "a"), persist) }
    assertEquals(listOf(setOf("a", "b")), writes)
    history.persistIfChanged(true, setOf("a", "b", "c"), persist)
    history.persistIfChanged(true, setOf("c"), persist)
    history.persistIfChanged(true, emptySet(), persist)
    history.persistIfChanged(true, emptySet(), persist)
    assertEquals(listOf(setOf("a", "b"), setOf("a", "b", "c"), setOf("c"), emptySet<String>()), writes)
  }

  @Test
  fun `history snapshots survive caller mutation and reset for a new space`() {
    val history = PollHistoryWrites()
    val writes = mutableListOf<Set<String>>()
    val persist: (Set<String>) -> Unit = { writes.add(it) }
    val seen = mutableSetOf("a")
    history.persistIfChanged(true, seen, persist)
    seen.add("b")
    history.persistIfChanged(true, seen, persist)
    assertEquals(listOf(setOf("a"), setOf("a", "b")), writes)
    history.reset()
    history.persistIfChanged(true, seen, persist)
    assertEquals(3, writes.size)
    history.persistIfChanged(false, seen, persist)
    assertEquals(4, writes.size)
  }

  @Test
  fun `failed history write is retried`() {
    val history = PollHistoryWrites()
    try {
      history.persistIfChanged(true, setOf("a")) { throw IllegalStateException() }
    } catch (_: IllegalStateException) {
      // A failed persistence attempt must not advance the snapshot.
    }
    var writes = 0
    history.persistIfChanged(true, setOf("a")) { writes++ }
    assertEquals(1, writes)
  }

  @Test
  fun `failures grow backoff to its cap and success resets it`() {
    val cadence = PollCadence()
    assertFalse(cadence.hasFailures)
    cadence.failure()
    assertTrue(cadence.hasFailures)
    assertEquals(60_000L, cadence.delayMs(0, true, 0))
    cadence.failure()
    assertEquals(120_000L, cadence.delayMs(0, true, 0))
    repeat(20) {
      cadence.failure()
      assertEquals(120_999L, cadence.delayMs(90_000, false, 999))
    }
    cadence.success()
    assertFalse(cadence.hasFailures)
    assertEquals(30_000L, cadence.delayMs(90_000, false, 999))
    cadence.failure()
    assertEquals(60_000L, cadence.delayMs(90_000, false, 0))
    cadence.success()
    assertEquals(8_000L, cadence.delayMs(0, false, 0))
  }

  @Test
  fun `success uses fast window or busy recent page then slow cadence`() {
    val cadence = PollCadence()
    assertEquals(8_000L, cadence.delayMs(59_999, false, 0))
    assertEquals(30_000L, cadence.delayMs(60_000, false, 0))
    assertEquals(8_000L, cadence.delayMs(90_000, true, 0))
  }

  @Test
  fun `곁가지가 처음 나타나면 지난 답은 알리지 않고, 본 대화의 새 답과 그 뒤 곁가지의 답은 알린다`() {
    // 곁가지를 모르던 앱이 남긴 기록.
    val seen = mutableSetOf("main")
    val completions = PollCompletions(seen)
    val old = run("last-week").copy(sideThreadId = "side")
    val whileUpdating = run("while-updating")
    val first = RunPage(listOf(whileUpdating, run("main"), old), sideChats = true)
    assertTrue(completions.meetSideChats(first))
    assertEquals(listOf(whileUpdating), completions.page(first.runs))

    // 앱을 다시 켜면 저장한 것만 남는다. 아직 알리지 못한 답을 잃지 않는다.
    val restarted = PollCompletions(seen).apply { knowsSideChats = completions.knowsSideChats }
    val new = run("new").copy(sideThreadId = "other")
    val next = RunPage(listOf(new) + first.runs, sideChats = true)
    assertFalse(restarted.meetSideChats(next))
    assertEquals(listOf(whileUpdating, new), restarted.page(next.runs))
  }

  @Test
  fun `곁가지가 가리던 본 대화의 지난 답은 알리지 않고, 그 뒤에 온 답과 다른 대화의 답은 알린다`() {
    // 옛 목록은 비공개 봇의 곁가지를 본 대화와 한 줄로 묶었다.
    val side = run("last-week").copy(sideThreadId = "side")
    val hidden = run("last-month")
    val group = run("group").copy(groupId = "group")
    val otherBot = run("other").copy(botId = "other")
    fun heard(vararg runs: RunRecord): List<RunRecord> {
      val completions = PollCompletions(mutableSetOf(side.runId))
      completions.meetSideChats(RunPage(runs.toList(), sideChats = true))
      return completions.page(runs.toList())
    }
    assertEquals(listOf(group, otherBot), heard(side, otherBot, group, hidden))
    // 처음 보는 곁가지는 본 대화를 가린 적이 없다.
    assertEquals(listOf(hidden), heard(side.copy(runId = "unseen"), hidden, side))
  }

  @Test
  fun `앱을 먼저 바꾸면, 곁가지를 아는 서버가 처음 답할 때까지 기다렸다가 지난 답을 거른다`() {
    val completions = PollCompletions(mutableSetOf("main"))
    val main = listOf(run("main"))
    assertFalse(completions.meetSideChats(RunPage(main, sideChats = false)))
    assertEquals(emptyList<RunRecord>(), completions.page(main))
    val newer = RunPage(listOf(run("last-week").copy(sideThreadId = "side")) + main, sideChats = true)
    assertTrue(completions.meetSideChats(newer))
    assertEquals(emptyList<RunRecord>(), completions.page(newer.runs))
  }

  @Test
  fun `옛 서버의 목록은 곁가지를 모르는 것으로 읽는다`() {
    assertFalse(runPage(JSONObject("""{"runs":[]}"""), "space").sideChats)
    assertTrue(runPage(JSONObject("""{"runs":[],"sideChats":true}"""), "space").sideChats)
  }

  @Test
  fun `곁가지에서 돈 작업은 본 대화가 아니라 그 곁가지의 답을 읽고 연다`() {
    val side = listed("threadId" to "side", "sideThreadId" to "side")
    assertEquals(mapOf("botId" to "bot", "sideThreadId" to "side"), chatTarget(side))
    assertEquals(
      "rakazo://thread?botId=bot&sideThreadId=side&name=A%26B&spaceId=space&threadId=side",
      link(side),
    )
  }

  @Test
  fun `본 대화와 그룹의 작업은 옛 서버의 답으로도 그 대화의 답을 읽고 연다`() {
    val direct = listed("groupId" to null)
    assertEquals(mapOf("botId" to "bot"), chatTarget(direct))
    assertEquals("rakazo://thread?botId=bot&name=A%26B&spaceId=space&threadId=thread", link(direct))
    val group = listed("groupId" to "group", "groupName" to "Team")
    assertEquals(mapOf("groupId" to "group"), chatTarget(group))
    assertEquals(
      "rakazo://group-thread?groupId=group&name=Team&spaceId=space&threadId=thread",
      link(group),
    )
  }

  @Test
  fun `얼굴은 곧 알릴 실패와 질문의 것만 받는다`() {
    val settings = NotificationSettings()
    val failed = run("new").copy(status = "failed")
    val told = run("told").copy(status = "failed")
    val muted = run("muted").copy(status = "failed", notificationsEnabled = false)
    val completions = PollCompletions(mutableSetOf("told"))
    fun failures(seeded: Boolean, open: String? = null) =
      completions.upcomingFailures(listOf(failed, told, muted, run("done")), seeded, settings) { it.threadId == open }
    assertEquals(listOf(failed), failures(seeded = true))
    assertTrue(failures(seeded = false).isEmpty())
    assertTrue(failures(seeded = true, open = failed.threadId).isEmpty())

    val question = run("ask").copy(status = "waiting_input")
    val questions = PollQuestions()
    assertEquals(listOf(question), questions.upcoming(listOf(question), settings))
    questions.fresh(listOf(question), settings)
    assertTrue(questions.upcoming(listOf(question), settings).isEmpty())
  }

  private fun link(run: RunRecord) = chatLink(run) { URLEncoder.encode(it, "UTF-8") }

  /** 서버의 작업 목록 한 줄을 읽은 것. */
  private fun listed(vararg fields: Pair<String, Any?>): RunRecord {
    val row = mapOf(
      "runId" to "run",
      "botId" to "bot",
      "botName" to "A&B",
      "threadId" to "thread",
      "status" to "completed",
      "trigger" to "user",
    )
    val root = JSONObject(mapOf("runs" to listOf(row + fields)))
    return runPage(root, "space").runs.single()
  }

  private fun run(id: String) = RunRecord(
    runId = id,
    spaceId = "space",
    botId = "bot",
    botName = "Bot",
    groupId = null,
    groupName = null,
    threadId = "thread-$id",
    sideThreadId = null,
    status = "completed",
    prompt = "Prompt",
    trigger = "message",
    notificationsEnabled = true,
  )

  private fun PollCompletions.page(
    recent: List<RunRecord>,
    seeded: Boolean = true,
    settings: NotificationSettings = NotificationSettings(),
    openThreadId: String? = null,
  ): List<RunRecord> = prepare(recent, seeded, settings, { it.threadId == openThreadId }) {
    error("unexpected attention notification")
  }
}
