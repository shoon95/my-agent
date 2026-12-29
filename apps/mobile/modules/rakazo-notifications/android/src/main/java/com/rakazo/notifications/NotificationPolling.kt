package com.rakazo.notifications

import org.json.JSONObject
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

/** 작업 목록. `sideChats`는 서버가 곁가지를 아는지다. 옛 서버는 곁가지를 빼거나 본 대화처럼 준다. */
internal data class RunPage(
  val runs: List<RunRecord>,
  val sideChats: Boolean,
  val quietHours: QuietHours? = null,
)

internal data class RunRecord(
  val runId: String,
  val spaceId: String,
  val botId: String,
  val botName: String,
  val groupId: String?,
  val groupName: String?,
  val threadId: String,
  /** 봇의 본 대화가 아니라 곁가지에서 돈 작업이면 그 곁가지. */
  val sideThreadId: String?,
  val status: String,
  val prompt: String,
  val trigger: String,
  val notificationsEnabled: Boolean,
  /** 끝났거나 답을 기다리기 시작한 때. */
  val at: Long? = null,
  /** 그 대화에 읽지 않은 것이 있는지. 모르는 옛 서버의 것은 읽지 않은 것으로 본다. */
  val unread: Boolean = true,
  /** 이 작업의 답이나 질문까지 읽었는지. 그 뒤에 온 다른 글은 읽지 않았을 수 있다. */
  val read: Boolean = false,
  /** 답을 기다리는 질문. 한 작업이 답을 받고 또 물으면 달라진다. */
  val waitingMessageId: String? = null,
)

internal fun runs(
  endpoint: String,
  token: String,
  spaceId: String,
  headers: String,
  filter: String,
): RunPage {
  // 웹에 열려 있던 화면이 읽은 것으로 만든 질문도 받는다.
  val input = JSONObject().put("filter", filter).put("sideChats", true).put("readQuestions", true)
  return runPage(rpc(endpoint, token, spaceId, headers, "runs/list", input), spaceId)
}

internal fun runPage(root: JSONObject, spaceId: String): RunPage {
  val rows = root.optJSONArray("runs") ?: throw IOException("Invalid activity response")
  val runs = List(rows.length()) { index ->
    runRecord(rows.optJSONObject(index) ?: throw IOException("Invalid activity response"), spaceId)
  }
  return RunPage(runs, root.optBoolean("sideChats"), quietHours(root))
}

private fun runRecord(row: JSONObject, spaceId: String) = RunRecord(
  runId = row.requiredString("runId"),
  spaceId = spaceId,
  botId = row.requiredString("botId"),
  botName = row.requiredString("botName"),
  groupId = row.optionalString("groupId"),
  groupName = row.optionalString("groupName"),
  threadId = row.requiredString("threadId"),
  sideThreadId = row.optionalString("sideThreadId"),
  status = row.requiredString("status"),
  prompt = row.optString("promptSnippet"),
  trigger = row.requiredString("trigger"),
  notificationsEnabled = row.optBoolean("notificationsEnabled", true),
  at = instant(row.optString("updatedAt")),
  unread = row.optBoolean("unread", true),
  read = row.optBoolean("read"),
  waitingMessageId = row.optionalString("waitingMessageId"),
)

private fun instant(iso: String): Long? = runCatching {
  SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
    .apply { timeZone = TimeZone.getTimeZone("UTC") }.parse(iso)?.time
}.getOrNull()

/** 작업이 돈 대화. 답을 읽을 때와 알림을 눌러 열 때 같은 곳을 가리킨다. */
internal fun chatTarget(run: RunRecord): Map<String, String> = when {
  run.groupId != null -> mapOf("groupId" to run.groupId)
  run.sideThreadId != null -> mapOf("botId" to run.botId, "sideThreadId" to run.sideThreadId)
  else -> mapOf("botId" to run.botId)
}

internal fun chatLink(run: RunRecord, encode: (String) -> String): String {
  val screen = if (run.groupId != null) "group-thread" else "thread"
  val name = if (run.groupId != null) run.groupName.orEmpty() else run.botName
  val query = chatTarget(run) + mapOf("name" to name, "spaceId" to run.spaceId, "threadId" to run.threadId)
  return "rakazo://$screen?" + query.entries.joinToString("&") { "${it.key}=${encode(it.value)}" }
}

internal class PollCompletions(private val seen: MutableSet<String>) {
  private data class Session(val endpoint: String, val spaceId: String, val token: String, val epoch: Long)
  private var session: Session? = null
  private val pending = linkedMapOf<String, RunRecord>()

  /** 이 폰이 곁가지가 든 목록을 받은 적이 있는지. */
  var knowsSideChats = false

  /**
   * 앱이나 서버가 새로 바뀌어 곁가지가 처음 나타나면, 그때 있는 것은 지난 답이라 본 것으로 친다. 처음이면
   * true이고 저장해야 한다.
   */
  fun meetSideChats(recent: RunPage): Boolean {
    if (knowsSideChats || !recent.sideChats) return false
    // 비공개 봇은 전에 곁가지가 본 대화를 가려, 이미 본 곁가지 답보다 먼저 끝난 답이 이제야 나온다.
    // 목록은 새것부터다.
    val hiding = mutableSetOf<String>()
    seen += recent.runs.filter { run ->
      if (run.sideThreadId != null && run.runId in seen) hiding += run.botId
      run.sideThreadId != null || (run.groupId == null && run.botId in hiding)
    }.map { it.runId }
    knowsSideChats = true
    return true
  }

  // The discard must reach storage before the poller can stop: a restart reloads
  // only what persisted, and would repost the muted reply once the bot is unmuted.
  fun muteBot(botId: String, persistSeen: () -> Unit) {
    val muted = pending.values.filter { it.botId == botId && it.groupId == null }
    muted.forEach { run ->
      pending.remove(run.runId)
      seen.add(run.runId)
    }
    if (muted.isNotEmpty()) persistSeen()
  }

  fun useSession(endpoint: String, spaceId: String, token: String, epoch: Long) {
    val next = Session(endpoint, spaceId, token, epoch)
    if (session != next) {
      pending.clear()
      session = next
    }
  }

  /** 곧 [prepare]가 알릴 실패. 이미 알렸거나 알림을 끈 것은 얼굴을 받지 않는다. */
  fun upcomingFailures(
    recent: List<RunRecord>,
    seeded: Boolean,
    settings: NotificationSettings,
    isOpenThread: (RunRecord) -> Boolean,
  ): List<RunRecord> =
    if (!seeded) emptyList()
    else recent.filter { it.status == "failed" && it.runId !in seen && alerts(it, settings) && !isOpenThread(it) }

  fun prepare(
    recent: List<RunRecord>,
    seeded: Boolean,
    settings: NotificationSettings,
    isOpenThread: (RunRecord) -> Boolean,
    attention: (RunRecord) -> Unit,
  ): List<RunRecord> {
    val candidates = LinkedHashMap(pending)
    recent.asReversed().forEach { candidates[it.runId] = it }
    pending.clear()
    if (!seeded) {
      seen += recent.map { it.runId }
    } else {
      candidates.values.forEach { run ->
        handleUnseenCompletion(run.runId, seen) {
          when {
            !alerts(run, settings) || isOpenThread(run) -> true
            run.status == "failed" -> {
              attention(run)
              true
            }
            run.status != "completed" -> true
            else -> {
              pending[run.runId] = run
              false
            }
          }
        }
      }
    }
    // Retain at most 100 reply records across generations, independently of the recent page.
    while (pending.size > 100) {
      val oldest = pending.keys.first()
      pending.remove(oldest)
      seen.add(oldest)
    }
    seen.retainAll(recent.map { it.runId }.toSet())
    return pending.values.toList()
  }

  fun complete(run: RunRecord, alreadyPosted: () -> Boolean, post: () -> Unit) {
    if (run.runId !in pending) return
    handleUnseenCompletion(run.runId, seen) {
      if (!alreadyPosted()) post()
      true
    }
    pending.remove(run.runId)
  }
}

/** 이 폰의 알림 설정으로 알릴 작업인지. */
internal fun alerts(run: RunRecord, settings: NotificationSettings): Boolean = run.notificationsEnabled && when {
  needsUser(run) -> settings.needsAttention
  // Only the server knows which agent-to-agent replies the user reads; it pushes those.
  run.status != "completed" || run.trigger == "bot_message" -> false
  // 다른 기기에서 이미 읽은 답이다. 서버 푸시도 읽은 답은 폰에 보내지 않는다.
  run.read -> false
  run.trigger == "routine" -> settings.scheduledTasks
  else -> settings.messages
}

/** 알림 하나가 알리는 일. 같은 작업도 다시 묻거나 묻고 나서 끝나면 다른 일이다. */
internal val RunRecord.notice get() = listOfNotNull(runId, status, waitingMessageId).joinToString(":")

/** 답을 기다리는 질문 가운데 이 폰이 이미 알린 것. */
internal class PollQuestions {
  private val told = mutableSetOf<String>()
  private var looked = false

  fun reset() {
    told.clear()
    looked = false
  }

  /** 곧 [fresh]가 알릴 질문. 잠금 밖에서 얼굴을 미리 받으려고 본다. */
  fun upcoming(waiting: List<RunRecord>, settings: NotificationSettings): List<RunRecord> =
    waiting.filter { alerts(it, settings) && it.notice !in told && (looked || !it.read) }

  /** 새로 알릴 질문. 처음 볼 때 이미 읽은 것은 답을 미뤄 둔 것이라, 앱을 켤 때마다 또 알리지 않는다. */
  fun fresh(waiting: List<RunRecord>, settings: NotificationSettings): List<RunRecord> {
    val news = waiting.filter { alerts(it, settings) && told.add(it.notice) && (looked || !it.read) }
    looked = true
    told.retainAll(waiting.map { it.notice }.toSet())
    return news
  }
}

internal fun needsUser(run: RunRecord): Boolean =
  run.status == "failed" || run.status == "waiting_input" || run.status == "waiting_takeover"

internal fun handleUnseenCompletion(
  runId: String,
  seen: MutableSet<String>,
  handle: () -> Boolean,
) {
  // Deferred reply lookups return false; only a posted or deliberately skipped run is seen.
  if (runId !in seen && handle()) seen.add(runId)
}

internal class PollTokenCache {
  @Volatile private var token: String? = null

  // The service commits under its generation lock after the expensive read.
  fun getOrLoad(load: () -> String, commit: (() -> Unit) -> Boolean): String? {
    token?.let { return it }
    val loaded = load()
    return if (commit { token = loaded }) loaded else null
  }

  fun reset() {
    token = null
  }
}

/** Sign-out clears the stored space id; only the session that still owns the history may write it. */
internal fun ownsStoredHistory(storedSpaceId: String?, sessionSpaceId: String?): Boolean =
  sessionSpaceId != null && storedSpaceId == sessionSpaceId

internal class PollHistoryWrites {
  private var persistedSeen: Set<String>? = null

  fun persistIfChanged(seeded: Boolean, seen: Set<String>, persist: (Set<String>) -> Unit) {
    if (!seeded || seen != persistedSeen) {
      val snapshot = seen.toSet()
      persist(snapshot)
      persistedSeen = snapshot
    }
  }

  fun reset() {
    persistedSeen = null
  }
}

internal class PollCadence {
  private var failures = 0
  val hasFailures: Boolean get() = failures > 0

  fun failure() {
    failures = (failures + 1).coerceAtMost(3)
  }

  fun success() {
    failures = 0
  }

  fun delayMs(elapsedMs: Long, recentPageBusy: Boolean, jitterMs: Long): Long =
    if (hasFailures) {
      minOf(120_000L, 30_000L * (1L shl failures)) + jitterMs
    } else {
      if (recentPageBusy || elapsedMs < 60_000L) 8_000L else 30_000L
    }
}
