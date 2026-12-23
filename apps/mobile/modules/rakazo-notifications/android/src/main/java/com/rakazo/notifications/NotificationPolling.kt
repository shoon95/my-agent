package com.rakazo.notifications

import org.json.JSONObject
import java.io.IOException
import java.text.ParsePosition
import java.text.SimpleDateFormat
import java.util.Locale

/** 작업은 끝난 시각을 적고 조금 뒤에 목록에 나온다. 이보다 먼저 끝난 것만 지난 작업으로 본다. */
private const val LISTED_LATE_MS = 5 * 60_000L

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
  /** 서버 시각(ms). 끝난 작업은 끝난 때다. */
  val updatedAt: Long,
  val prompt: String,
  val trigger: String,
  val notificationsEnabled: Boolean,
)

internal fun runRecord(row: JSONObject, spaceId: String) = RunRecord(
  runId = row.requiredString("runId"),
  spaceId = spaceId,
  botId = row.requiredString("botId"),
  botName = row.requiredString("botName"),
  groupId = row.optionalString("groupId"),
  groupName = row.optionalString("groupName"),
  threadId = row.requiredString("threadId"),
  sideThreadId = row.optionalString("sideThreadId"),
  status = row.requiredString("status"),
  updatedAt = serverTime(row.requiredString("updatedAt")),
  prompt = row.optString("promptSnippet"),
  trigger = row.requiredString("trigger"),
  notificationsEnabled = row.optBoolean("notificationsEnabled", true),
)

/** 안드로이드 7에는 java.time이 없다. */
private fun serverTime(text: String): Long =
  SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSX", Locale.US).parse(text, ParsePosition(0))?.time
    ?: throw IOException("Invalid activity response")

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

  /** 본 작업 가운데 가장 늦게 끝난 때. */
  var seenUntil = 0L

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

  fun prepare(
    recent: List<RunRecord>,
    seeded: Boolean,
    settings: NotificationSettings,
    isOpenThread: (RunRecord) -> Boolean,
    attention: (RunRecord) -> Unit,
  ): List<RunRecord> {
    // 목록은 대화마다 마지막 작업 하나다. 서버가 곁가지를 새로 주거나 다른 대화를 지우면 예전에 끝난
    // 작업이 처음 나타난다. 새 답이 아니다.
    seen += recent.filter { it.runId !in pending && it.updatedAt < seenUntil - LISTED_LATE_MS }.map { it.runId }
    seenUntil = maxOf(seenUntil, recent.maxOfOrNull { it.updatedAt } ?: 0L)
    val candidates = LinkedHashMap(pending)
    recent.asReversed().forEach { candidates[it.runId] = it }
    pending.clear()
    if (!seeded) {
      seen += recent.map { it.runId }
    } else {
      candidates.values.forEach { run ->
        handleUnseenCompletion(run.runId, seen) {
          when {
            !run.notificationsEnabled || isOpenThread(run) -> true
            // Only the server knows which agent-to-agent replies the user reads; it pushes those.
            run.trigger == "bot_message" && run.status == "completed" -> true
            run.status == "failed" && settings.needsAttention -> {
              attention(run)
              true
            }
            run.status != "completed" -> true
            run.trigger == "routine" && !settings.scheduledTasks -> true
            run.trigger != "routine" && !settings.messages -> true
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
