// My Agent v19에서 수정한 Rakazo 파일입니다. 변경 내역은 저장소의 MIGRATION.md에 있습니다.
package com.rakazo.notifications

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.os.SystemClock
import android.util.Log
import com.rakazo.homewidget.HomeWidget
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONException
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin
import kotlin.random.Random

internal class ApiException(val status: Int) : IOException()

/** 로그아웃은 이 잠금 안에서 알림과 저장한 것을 지운다. 그 뒤에 앞 계정의 것을 다시 띄우지 않게 함께 쓴다. */
internal val sessionLock = Any()
private const val MAX_RPC_RESPONSE_BYTES = 16 * 1024 * 1024

class RakazoNotificationService : Service() {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private lateinit var manager: NotificationManager
  private var pollJob: Job? = null
  private val mail by lazy { PersonalMail(this) }
  private val quietNews by lazy { QuietNews(AndroidQuietPhone(this)) }
  @Volatile private var showingMailStandby = false
  /** 떠 있는 작업 표시를 그린 것. 표시가 없으면 null이다. */
  private var drawLive: (() -> Unit)? = null
  private val knownCompleted = mutableSetOf<String>()
  private val completions = PollCompletions(knownCompleted)
  private val questions = PollQuestions()
  private var historySpaceId: String? = null
  private val tokenCache = PollTokenCache()
  private val historyWrites = PollHistoryWrites()
  private val portraits = Portraits()

  override fun onCreate() {
    super.onCreate()
    manager = getSystemService(NotificationManager::class.java)
    val state = getSharedPreferences(STATE_PREFERENCES, MODE_PRIVATE)
    if (!state.getBoolean(THREAD_NOTIFICATION_IDS, false)) {
      manager.cancelAll()
      state.edit().putBoolean(THREAD_NOTIFICATION_IDS, true).apply()
    }
    createRakazoChannels(this)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    // Channel names follow the current locale; recreating an existing channel updates its copy.
    createRakazoChannels(this)
    var redrawn = false
    val generation = synchronized(sessionLock) {
      if (intent?.getBooleanExtra(EXTRA_RESET_TOKEN, false) == true) tokenCache.reset()
      intent?.getStringExtra(EXTRA_MUTED_BOT_ID)?.let { botId ->
        // Only a seeded poll can hold pending replies, and a discard always changes the
        // seen set, so the mute persists here instead of waiting for the next poll.
        completions.muteBot(botId) {
          val stored = getSharedPreferences(STATE_PREFERENCES, MODE_PRIVATE).getString(SEEN_RUNS_SPACE_ID, null)
          if (ownsStoredHistory(stored, historySpaceId)) persistCompleted(seeded = true)
        }
      }
      sessionGeneration.incrementAndGet().also {
        val opened = intent?.action == ACTION_THREAD_CHANGED && (openBotId != null || openThreadId != null)
        if (opened) clearLive()
        else if (intent?.action == ACTION_CONTENT_CHANGED) redrawn = redrawLive()
      }
    }
    mail.refresh(scope)
    if (!redrawn && mail.activeStream() != null && !showMailStandby()) mail.stop()
    // 연결이 끊겨 있어도 메일 표시만 바로 제거하고 봇의 작업 알림은 유지한다.
    if (showingMailStandby && mail.activeStream() == null) clearLive()
    pollJob?.cancel()
    pollJob = scope.launch { poll(generation) }
    return START_STICKY
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onDestroy() {
    mail.stop()
    tokenCache.reset()
    scope.cancel()
    super.onDestroy()
  }

  private suspend fun poll(generation: Long) {
    var selectedAvatarStyle: String? = null
    val startedAt = SystemClock.elapsedRealtime()
    val cadence = PollCadence()
    val storage = NotificationStorage(this)
    // 서버나 공간이 바뀌면 폴링을 새로 시작한다. 앞 폴링이 앞 계정의 토큰을 새 서버에 보내지 않게 처음 값만 쓴다.
    val endpoint = storage.endpoint
    val spaceId = storage.spaceId
    val headers = storage.headers
    while (scope.isActive) {
      val settings = storage.settings
      if (
        !settings.liveConnection ||
        endpoint.isBlank() ||
        !isAllowedNotificationEndpoint(endpoint)
      ) {
        stopIfCurrent(generation)
        return
      }
      val token = tokenCache.getOrLoad({ storage.token }) { cache ->
        runIfCurrent(generation, cache)
      } ?: return
      if (token.isBlank()) {
        stopIfCurrent(generation)
        return
      }
      if (spaceId.isBlank()) return waitForIdleMail(generation)
      val seeded = prepareHistorySpace(generation, endpoint, spaceId, token) ?: return
      val copyContext = localizedContext(this, storage.locale)
      var recentPageBusy = true
      try {
        if (generation != sessionGeneration.get()) return
        val avatarStyle = selectedAvatarStyle
          ?: avatarStyle(endpoint, token, spaceId, headers)
            .also { selectedAvatarStyle = it }
        if (generation != sessionGeneration.get()) return
        mail.runNews.checking()
        val active = runs(endpoint, token, spaceId, headers, "active").runs
        val working = active.filter(::isWorking).filter { it.notificationsEnabled }
        if (generation != sessionGeneration.get()) return
        val page = runs(endpoint, token, spaceId, headers, "recent")
        val recent = page.runs
        // 알림은 잠금 안에서 띄우므로 얼굴은 그 전에 받아 둔다. 실패한 작업은 최근 목록에만 있다.
        for (run in (active + recent.filter { it.status == "failed" }).distinctBy { it.botId }) {
          if (generation != sessionGeneration.get()) return
          loadPortrait(run, endpoint, token, headers)
        }
        var replyLookups = emptyList<RunRecord>()
        val immediate = mutableListOf<Pair<RunRecord, NotificationCopy>>()
        if (!runIfCurrent(generation) {
            recentPageBusy = recent.size >= RECENT_LIMIT && recent.any { it.runId !in knownCompleted }
            val visibleWorking = working.filterNot(::isOpenThread)
            if (visibleWorking.isEmpty()) clearLive() else {
              showLive(visibleWorking, avatarStyle, copyContext)
            }
            val metSideChats = completions.meetSideChats(page)
            replyLookups = completions.prepare(recent, seeded, settings, ::isOpenThread) { run ->
              immediate += run to attentionCopy(copyContext, run)
            }
            persistCompleted(seeded && !metSideChats)
            val waiting = active.filter { it.status == "waiting_input" || it.status == "waiting_takeover" }
            HomeWidget.addWaiting(this, spaceId, waiting.associate { it.runId to if (it.groupId == null) listOfNotNull("bot", it.botId, it.sideThreadId).joinToString(":") else "group:${it.groupId}" })
            questions.fresh(waiting, settings).forEach { immediate += it to attentionCopy(copyContext, it) }
            quietNews.follow(page.quietHours)
            immediate.forEach { (run, copy) -> post(run, copy, page.quietHours) }
          }
        ) {
          return
        }
        for (run in replyLookups) {
          if (generation != sessionGeneration.get()) return
          loadPortrait(run, endpoint, token, headers)
          if (generation != sessionGeneration.get()) return
          val reply = runCatching {
            latestReply(endpoint, token, spaceId, headers, run)
          }.getOrElse { if (it is ApiException && it.status == 401) throw it else "" }
          if (!runIfCurrent(generation) {
              completions.complete(run, alreadyPosted = {
                manager.activeNotifications.any {
                  it.notification.extras.getString(EXTRA_RUN_ID) == run.runId
                }
              }) {
                if (reply != null) {
                  val bodyText = reply.ifBlank { run.prompt }
                  if (bodyText.isNotBlank()) {
                    post(
                      run,
                      NotificationCopy(
                        title = run.groupName ?: run.botName,
                        body = bodyText,
                        channel = if (run.trigger == "routine") Channels.SCHEDULED else Channels.MESSAGES,
                      ),
                      page.quietHours,
                    )
                  }
                }
              }
              persistCompleted(true)
            }
          ) {
            return
          }
        }
        if (working.isEmpty()) {
          waitForIdleMail(generation)
          return
        }
        cadence.success()
      } catch (error: ApiException) {
        if (error.status == 401) {
          runIfCurrent(generation) { HomeWidget.clear(this); stop() }
          return
        }
        cadence.failure()
      } catch (_: IOException) {
        cadence.failure()
      } catch (_: RuntimeException) {
        cadence.failure()
      }
      val delayMs = cadence.delayMs(
        SystemClock.elapsedRealtime() - startedAt,
        recentPageBusy,
        if (cadence.hasFailures) Random.nextLong(0, 1_000) else 0,
      )
      delay(delayMs)
    }
  }

  private fun loadPortrait(run: RunRecord, endpoint: String, token: String, headers: String) =
    portraits.load(run.botId) { fetchPortrait(endpoint, token, run.spaceId, headers, run.botId) }

  private fun runIfCurrent(generation: Long, action: () -> Unit): Boolean {
    synchronized(sessionLock) {
      if (generation != sessionGeneration.get()) return false
      action()
      return true
    }
  }

  private fun persistCompleted(seeded: Boolean) {
    historyWrites.persistIfChanged(seeded, knownCompleted) { seen ->
      getSharedPreferences(STATE_PREFERENCES, MODE_PRIVATE).edit()
        .putStringSet(SEEN_RUNS, seen)
        .putBoolean(SEEN_RUNS_SEEDED, true)
        .putBoolean(KNOWS_SIDE_CHATS, completions.knowsSideChats)
        .apply()
    }
  }

  private fun prepareHistorySpace(generation: Long, endpoint: String, spaceId: String, token: String): Boolean? =
    synchronized(sessionLock) {
      if (generation != sessionGeneration.get()) return null
      completions.useSession(endpoint, spaceId, token, sessionEpoch)
      val state = getSharedPreferences(STATE_PREFERENCES, MODE_PRIVATE)
      if (historySpaceId != spaceId) {
        knownCompleted.clear()
        questions.reset()
        historyWrites.reset()
        if (state.getString(SEEN_RUNS_SPACE_ID, null) == spaceId) {
          knownCompleted += state.getStringSet(SEEN_RUNS, emptySet()).orEmpty()
        } else {
          state.edit()
            .putString(SEEN_RUNS_SPACE_ID, spaceId)
            .remove(SEEN_RUNS)
            .putBoolean(SEEN_RUNS_SEEDED, false)
            .remove(KNOWS_SIDE_CHATS)
            .apply()
        }
        completions.knowsSideChats = state.getBoolean(KNOWS_SIDE_CHATS, false)
        historySpaceId = spaceId
      }
      state.getBoolean(SEEN_RUNS_SEEDED, false)
    }

  private fun post(run: RunRecord, copy: NotificationCopy, hours: QuietHours?) {
    if (!run.notificationsEnabled || isOpenThread(run)) return
    if (quietNews.hold(run, hours)) return
    val sender = NotificationSender(run.botId, run.botName, portraits.known(run.botId))
    val shown = NotificationContent.allowed(this, copy.copy(sender = sender))
    // A push can arrive alongside this status fallback. Only the server push can play sound.
    val notification = builder(shown.channel)
      .withoutSound()
      .setSmallIcon(R.drawable.ic_rakazo_notification)
      .setContentTitle(shown.title)
      .setContentText(shown.body)
      .setStyle(Notification.BigTextStyle().bigText(shown.body))
      .setContentIntent(openApp(run))
      .addExtras(Bundle().apply {
        if (run.status == "completed") putString(EXTRA_RUN_ID, run.runId)
        putString(EXTRA_NOTICE, run.notice)
        putString("rakazo.spaceId", run.spaceId)
        putString("rakazo.botId", run.botId)
        putString("rakazo.threadId", run.threadId)
      })
      .setAutoCancel(true)
      .setCategory(Notification.CATEGORY_MESSAGE)
    ChatNotice.draw(this, notification, shown, run.threadId, chatIntent(run).takeIf { run.groupId == null && run.sideThreadId == null }, run.at ?: System.currentTimeMillis())
    manager.notify(run.threadId.hashCode(), notification.build())
  }

  private fun showLive(active: List<RunRecord>, avatarStyle: String, context: Context) {
    val primary = active.first()
    val title = when (active.size) {
      1 -> context.getString(R.string.rakazo_live_one, primary.botName)
      else -> context.getString(R.string.rakazo_live_many, primary.botName, active.size - 1)
    }
    val body = when {
      active.size == 1 -> primary.prompt
      else -> active.take(3).joinToString(" · ") { it.botName }
    }
    val sender = NotificationSender(primary.botId, primary.botName)
    val shown = NotificationContent.allowed(this, NotificationCopy(title, body, Channels.LIVE, sender))
    val liveBuilder = builder(shown.channel)
      .setSmallIcon(
        liveStatusIcon(shown.sender, avatarStyle),
      )
      .setContentTitle(shown.title)
      .setContentText(shown.body)
      .setStyle(Notification.BigTextStyle().bigText(shown.body))
      .setContentIntent(openApp(primary))
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setCategory(Notification.CATEGORY_SERVICE)
    if (Build.VERSION.SDK_INT >= 36) {
      liveBuilder.extras.putBoolean(PROMOTED_ONGOING_EXTRA, true)
      liveBuilder.setShortCriticalText(context.getString(R.string.rakazo_live_working))
    }
    foreground(liveBuilder.build())
    drawLive = { showLive(active, avatarStyle, context) }
  }

  /** 서버에 묻지 않고 작업 표시를 그 자리에서 다시 그린다. 그리지 못하면 내용이 남지 않게 없앤다. */
  private fun redrawLive(): Boolean {
    val draw = drawLive ?: return false
    return runCatching(draw).onFailure { clearLive() }.isSuccess
  }

  private fun foreground(notification: Notification, standby: Boolean = false) {
    if (Build.VERSION.SDK_INT >= 34) {
      startForeground(
        LIVE_NOTIFICATION_ID,
        notification,
        ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING,
      )
    } else {
      startForeground(LIVE_NOTIFICATION_ID, notification)
    }
    showingMailStandby = standby
    drawLive = null
  }

  private fun liveStatusIcon(bot: NotificationSender?, avatarStyle: String): Icon {
    if (bot == null || avatarStyle != "organic") {
      return Icon.createWithResource(this, R.drawable.ic_rakazo_notification)
    }
    val bitmap = Bitmap.createBitmap(96, 96, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    val seed = bot.id.fold(0) { hash, character -> hash * 31 + character.code }
    val phase = (seed and 0xff) / 255.0 * PI * 2
    val lobes = 5 + (seed and 3)
    val path = Path()
    repeat(32) { index ->
      val angle = index / 32.0 * PI * 2
      val radius = 34 + sin(angle * lobes + phase) * 4 + cos(angle * 3 - phase) * 2
      val x = (48 + cos(angle) * radius).toFloat()
      val y = (48 + sin(angle) * radius).toFloat()
      if (index == 0) path.moveTo(x, y) else path.lineTo(x, y)
    }
    path.close()
    canvas.drawPath(path, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE })
    val eyes = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      xfermode = PorterDuffXfermode(PorterDuff.Mode.CLEAR)
    }
    canvas.drawRoundRect(35f, 36f, 41f, 58f, 3f, 3f, eyes)
    canvas.drawRoundRect(55f, 36f, 61f, 58f, 3f, 3f, eyes)
    return Icon.createWithBitmap(bitmap)
  }

  private fun showMailStandby(): Boolean = try {
    foreground(
      builder(Channels.LIVE)
        .setSmallIcon(R.drawable.ic_rakazo_notification)
        // 묶음 이름이 없으면 Android가 비서의 다른 알림을 이 표시와 한 묶음으로 접는다.
        .setGroup("rakazo.standby")
        .setContentTitle(mail.standbyTitle())
        .setContentIntent(openApp())
        .setOnlyAlertOnce(true)
        .setOngoing(true)
        .setCategory(Notification.CATEGORY_SERVICE)
        .build(),
      standby = true,
    )
    true
  } catch (_: RuntimeException) {
    // Android가 백그라운드 시작을 거절하면 표시 없이 연결을 유지하지 않는다.
    false
  }

  /** 폴링이 멈춰도 비서의 신호를 듣는 동안 서비스는 남고, 봇의 일이 바뀌면 폴링을 다시 시작한다. */
  private suspend fun waitForIdleMail(generation: Long) {
    val changed = mail.runNews.await(mail.activeStream()) {
      synchronized(sessionLock) { generation == sessionGeneration.get() && showMailStandby() }
    }
    runIfCurrent(generation) { if (changed) pollJob = scope.launch { poll(generation) } else stop() }
  }

  private fun clearLive() {
    if (mail.activeStream() != null && showMailStandby()) return
    stopForeground(STOP_FOREGROUND_REMOVE)
    showingMailStandby = false
    drawLive = null
    manager.cancel(LIVE_NOTIFICATION_ID)
  }

  private fun isOpenThread(run: RunRecord): Boolean = isOpenThread(run.botId, run.threadId)

  @Suppress("DEPRECATION")
  private fun builder(channel: String): Notification.Builder =
    if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, channel) else Notification.Builder(this)

  private fun chatIntent(run: RunRecord): Intent =
    Intent(Intent.ACTION_VIEW, Uri.parse(chatLink(run) { Uri.encode(it) }))
      .setPackage(packageName)
      .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)

  private fun openApp(run: RunRecord? = null): PendingIntent {
    val intent = if (run != null) chatIntent(run) else {
      (packageManager.getLaunchIntentForPackage(packageName) ?: Intent(Intent.ACTION_VIEW, Uri.parse("rakazo://")))
        .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    return PendingIntent.getActivity(
      this,
      run?.threadId?.hashCode() ?: 0,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private fun stop() {
    drawLive = null
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  private fun stopIfCurrent(generation: Long) {
    runIfCurrent(generation) { stop() }
  }

  companion object {
    private const val TAG = "RakazoNotifications"
    private const val LIVE_NOTIFICATION_ID = 1101
    private const val ACTION_THREAD_CHANGED = "com.rakazo.notifications.THREAD_CHANGED"
    internal const val ACTION_CONTENT_CHANGED = "com.rakazo.notifications.CONTENT_CHANGED"
    private const val PROMOTED_ONGOING_EXTRA = "android.requestPromotedOngoing"
    private const val RECENT_LIMIT = 20 // The API's page size (kept-in-step check).
    private const val EXTRA_RESET_TOKEN = "com.rakazo.notifications.RESET_TOKEN"
    private const val EXTRA_MUTED_BOT_ID = "com.rakazo.notifications.MUTED_BOT_ID"
    internal const val STATE_PREFERENCES = "com.rakazo.notification_state"
    private const val SEEN_RUNS = "seen_runs"
    private const val SEEN_RUNS_SEEDED = "seen_runs_seeded"
    private const val KNOWS_SIDE_CHATS = "knows_side_chats"
    private const val SEEN_RUNS_SPACE_ID = "seen_runs_space_id"
    internal const val EXTRA_RUN_ID = "rakazo.runId"
    internal const val EXTRA_NOTICE = "rakazo.notice"
    private const val THREAD_NOTIFICATION_IDS = "thread_notification_ids"
    private val sessionGeneration = AtomicLong()
    @Volatile internal var sessionEpoch = 0L
      private set
    private var openBotId: String? = null
    private var openThreadId: String? = null

    fun start(context: Context, resetToken: Boolean = true, action: String? = null, mutedBotId: String? = null) {
      val intent = Intent(context, RakazoNotificationService::class.java)
        .putExtra(EXTRA_RESET_TOKEN, resetToken)
      if (action != null) intent.action = action
      if (mutedBotId != null) intent.putExtra(EXTRA_MUTED_BOT_ID, mutedBotId)
      runCatching { context.startService(intent) }
        .onFailure { error -> Log.w(TAG, "Could not start notification poller", error) }
    }

    fun stop(context: Context) {
      context.stopService(Intent(context, RakazoNotificationService::class.java))
    }

    fun isOpenThread(botId: String, threadId: String): Boolean = synchronized(sessionLock) {
      if (openThreadId != null) openThreadId == threadId else openBotId == botId
    }

    fun setOpenThread(context: Context, botId: String?, threadId: String?) {
      synchronized(sessionLock) {
        openBotId = botId
        openThreadId = threadId
      }
      if (threadId != null) {
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.cancel(threadId.hashCode())
        manager.cancel(SenderPush.notificationId(threadId))
      }
      start(context, resetToken = false, action = ACTION_THREAD_CHANGED)
    }

    fun clearSession(context: Context) {
      synchronized(sessionLock) {
        sessionGeneration.incrementAndGet()
        sessionEpoch++
        openBotId = null
        openThreadId = null
        stop(context)
        context.getSharedPreferences(STATE_PREFERENCES, MODE_PRIVATE).edit().clear().apply()
        context.getSystemService(NotificationManager::class.java).cancelAll()
        ChatNotice.forget(context)
      }
    }
  }
}

/** A child in a summary-only group stays silent even on a channel that allows sound. */
internal fun Notification.Builder.withoutSound(): Notification.Builder =
  setGroup("rakazo.silent").setGroupAlertBehavior(Notification.GROUP_ALERT_SUMMARY)

internal object Channels {
  const val LIVE = "rakazo_live"
  const val MESSAGES = "rakazo_messages"
  const val SCHEDULED = "rakazo_scheduled"
  const val ATTENTION = "rakazo_attention"
}

private fun isWorking(run: RunRecord): Boolean =
  run.status == "queued" || run.status == "leased" || run.status == "running"

private fun avatarStyle(endpoint: String, token: String, spaceId: String, headers: String): String =
  rpc(endpoint, token, spaceId, headers, "me", JSONObject()).optString("avatarStyle", "organic")

private fun latestReply(
  endpoint: String,
  token: String,
  spaceId: String,
  headers: String,
  run: RunRecord,
): String? {
  val root = rpc(endpoint, token, spaceId, headers, "threads/get", JSONObject(chatTarget(run)))
  val messages = root.optJSONArray("messages") ?: return ""
  for (messageIndex in messages.length() - 1 downTo 0) {
    val message = messages.optJSONObject(messageIndex) ?: continue
    if (message.optString("role") != "bot") continue
    if (message.optString("runId") != run.runId) continue
    if (run.groupId != null && message.optString("botId") != run.botId) continue
    val blocks = message.optJSONArray("blocks") ?: return ""
    val text = mutableListOf<String>()
    for (blockIndex in 0 until blocks.length()) {
      val block = blocks.optJSONObject(blockIndex) ?: continue
      if (block.optString("kind") == "handoff") return null
      block.optString("text").takeIf(String::isNotBlank)?.let(text::add)
    }
    return markdownToPreview(text.joinToString("\n"))
  }
  return ""
}

private val TABLE_ROW = Regex("\\s*\\|(.+)\\|\\s*")
private val BREAK_LINE = Regex("\\s*[-*_]{3,}\\s*")
private val ATX_CLOSING_MARKER = Regex("(^|\\n)( {0,3}#{1,6}(?=[ \\t])[^\\n]*?)[ \\t]#+[ \\t]*(?=\\n|\\z)")
private val FENCE_OPEN = Regex("^ {0,3}(`{3,}|~{3,})(.*)$")
private const val PAYLOAD_MARK = '\uE000'
/** A preview is one line. Cap the source so one huge reply cannot stall the poll loop. */
private const val MAX_PREVIEW_SOURCE = 4_096
private val ESCAPE_RE =
    Regex("\\\\([!\"#$%&'()*+,\\-./:;<=>?@\\[\\\\\\]^_`{|}~])")
private val AUTOLINK_URL = Regex("<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^<>\\s]*)>")
private val AUTOLINK_EMAIL = Regex("<([^<>\\s]+@[^<>\\s]+\\.[^<>\\s]+)>")
private val UNDERSCORE_RUN = Regex("_+")
private val WORD_CHAR_AT_START = Regex("^[\\p{L}\\p{N}\\p{M}]")
// \z pins to the absolute end: Java `$` would also match before a trailing newline.
private val WORD_CHAR_AT_END = Regex("[\\p{L}\\p{N}\\p{M}]\\z")
// Android's ICU regex engine rejects Java's UNICODE_CHARACTER_CLASS inline flag. Spell out Unicode
// White_Space: separator characters plus ASCII whitespace and NEXT LINE.
private val NON_SPACE_AT_END = Regex("[^\\p{Z}\\u0009-\\u000D\\u0085]\\z")
private val NON_SPACE_AT_START = Regex("^[^\\p{Z}\\u0009-\\u000D\\u0085]")

/**
 * Escaped punctuation (\\*, \\|, ...) becomes a payload token so no later
 * pass can eat it — including splitTableCells and the emphasis strips.
 * Restored to the literal char at the very end. Mirrors takeEscapes.
 */
private fun takeEscapes(text: String, stash: (String) -> String): String =
  ESCAPE_RE.replace(text) { m -> stash(m.groupValues[1]) }

/**
 * Paired backtick spans stash their contents (delimiters dropped) so escapes,
 * pipes, and markers inside code stay literal. Unmatched runs are literal.
 * Mirrors takeInlineCode.
 */
private fun takeInlineCode(text: String, stash: (String) -> String): String {
  val out = StringBuilder()
  var i = 0
  while (i < text.length) {
    if (text[i] != '`') {
      out.append(text[i])
      i++
      continue
    }
    var n = 0
    while (i + n < text.length && text[i + n] == '`') n++
    val close = findInlineCodeClose(text, i + n, n)
    if (close == -1) {
      out.append(text, i, i + n)
      i += n
    } else {
      out.append(stash(text.substring(i + n, close)))
      i = close + n
    }
  }
  return out.toString()
}

/**
 * `[label](dest)` keeps the label and `![alt](src)` keeps the alt. Bracket and
 * destination matching are stack-based, so nested `[]` or `()` cannot end a
 * link early; malformed candidates stay literal. Mirrors takeLinks.
 */
private fun takeLinks(text: String): String {
  val closeBracket = closerAt(text, '[', ']')
  val closeParen = closerAt(text, '(', ')')
  val out = StringBuilder()
  var i = 0
  while (i < text.length) {
    val image = text.startsWith("![", i)
    if (image || text[i] == '[') {
      val open = if (image) i + 1 else i
      val labelEnd = closeBracket[open]
      if (labelEnd != null && labelEnd + 1 < text.length && text[labelEnd + 1] == '(') {
        val destEnd = closeParen[labelEnd + 1]
        if (destEnd != null) {
          out.append(text, open + 1, labelEnd)
          i = destEnd + 1
          continue
        }
      }
    }
    out.append(text[i])
    i++
  }
  return out.toString()
}

/** Matching-close index for each opener; a backslash skips the next char. Mirrors closerAt. */
private fun closerAt(text: String, open: Char, close: Char): Array<Int?> {
  val closeAt = arrayOfNulls<Int>(text.length)
  val stack = mutableListOf<Int>()
  var i = 0
  while (i < text.length) {
    if (text[i] == '\\') {
      i += 2
      continue
    }
    if (text[i] == open) {
      stack.add(i)
    } else if (text[i] == close) {
      val start = if (stack.isEmpty()) null else stack.removeAt(stack.lastIndex)
      if (start != null) closeAt[start] = i
    }
    i++
  }
  return closeAt
}

/**
 * Source window for a preview. Messages that already fit are returned whole.
 * Past the cap, leading whitespace is skipped first so a pad cannot hide the body.
 * Mirrors boundedPreviewSource.
 */
private data class PreviewSource(val text: String, val truncated: Boolean)

private fun boundedPreviewSource(markdown: String): PreviewSource {
  val normalized = markdown.replace("\r\n", "\n").replace("\r", "\n")
  if (normalized.length <= MAX_PREVIEW_SOURCE) return PreviewSource(normalized, false)
  val body = normalized.trimStart()
  if (body.length <= MAX_PREVIEW_SOURCE) return PreviewSource(body, false)
  var end = MAX_PREVIEW_SOURCE
  if (body[end - 1].isHighSurrogate()) end -= 1
  return PreviewSource(body.substring(0, end), true)
}

/**
 * Fenced blocks stash their body (open/close lines dropped) so interior text
 * — separators, pipes, markers — survives untouched. Unclosed fences stay
 * literal lines, except when the preview cap cut off the closer: that body
 * is stashed so the opener and stripped code cannot leak into the preview.
 * A scan that finds no closer line does not rescan the tail. Mirrors takeFencedCode.
 */
private fun takeFencedCode(
  text: String,
  stash: (String) -> String,
  truncated: Boolean,
): String {
  val lines = text.split("\n")
  val out = mutableListOf<String>()
  var i = 0
  while (i < lines.size) {
    val line = lines[i]
    val open = FENCE_OPEN.matchEntire(line)
    val marker = open?.groupValues?.get(1)
    if (open == null || marker == null ||
      (marker[0] == '`' && open.groupValues[2].contains('`'))
    ) {
      out.add(line)
      i++
      continue
    }
    val body = mutableListOf<String>()
    var closed = false
    var sawCloser = false
    var j = i + 1
    while (j < lines.size) {
      val close = FENCE_OPEN.matchEntire(lines[j])
      val closeMarker = close?.groupValues?.get(1)
      if (close != null && closeMarker != null && close.groupValues[2].isBlank()) {
        sawCloser = true
        if (closeMarker[0] == marker[0] && closeMarker.length >= marker.length) {
          closed = true
          break
        }
      }
      body.add(lines[j])
      j++
    }
    if (!closed) {
      if (truncated && j == lines.size) {
        out.add(stash(body.joinToString("\n")))
        break
      }
      out.add(line)
      if (!sawCloser) {
        for (k in i + 1 until lines.size) out.add(lines[k])
        break
      }
      i++
      continue
    }
    out.add(stash(body.joinToString("\n")))
    i = j + 1
  }
  return out.joinToString("\n")
}

/** Matching `>` for a tag at `<`, ignoring `>` inside quoted attributes. Mirrors htmlTagClose. */
private fun htmlTagClose(text: String, open: Int): Int {
  if (text.startsWith("<!--", open)) {
    val close = text.indexOf("-->", open + 4)
    return if (close == -1) text.length - 1 else close + 2
  }
  var quote: Char? = null
  var gtInOpenQuote = -1
  for (i in open + 1 until text.length) {
    val ch = text[i]
    if (quote != null) {
      if (ch == quote) {
        quote = null
        gtInOpenQuote = -1
        continue
      }
      if (ch == '>' && gtInOpenQuote == -1) gtInOpenQuote = i
      continue
    }
    if (ch == '"' || ch == '\'') {
      quote = ch
      continue
    }
    if (ch == '>') return i
  }
  if (gtInOpenQuote != -1) return gtInOpenQuote
  // Unclosed quote with no `>`: consume the rest so attribute text cannot leak.
  return if (quote != null && text.length > open + 1) text.length - 1 else -1
}

private val HTML_TAG_START =
  Regex("""(?:[!?]|/?[A-Za-z][A-Za-z0-9-]*(?:[/>]|\s+(?:[/>]|[A-Za-z_:@][^\s"'<>/=&]*(?:[\s=/>]|$))))""")

/** A tag opens with `!`, `?`, or a name followed by whitespace, `/` or `>` and attribute-like content. Mirrors isHtmlTagStart. */
private fun isHtmlTagStart(text: String, at: Int): Boolean =
  HTML_TAG_START.matchAt(text, at + 1) != null

/** `<...>` spans that open like a tag drop to a single space. Mirrors stripHtmlTags. */
private fun stripHtmlTags(text: String): String {
  val out = StringBuilder()
  var i = 0
  while (i < text.length) {
    if (text[i] == '<' && isHtmlTagStart(text, i)) {
      val close = htmlTagClose(text, i)
      if (close != -1) {
        out.append(' ')
        i = close + 1
        continue
      }
    }
    out.append(text[i])
    i++
  }
  return out.toString()
}

private data class Delimiter(val start: Int, val end: Int, var removed: Int)

/** Pair delimiter runs once, without rescanning unmatched suffixes. Mirrors stripUnderscoreEmphasis. */
private fun stripUnderscoreEmphasis(text: String): String {
  val delimiters = mutableListOf<Delimiter>()
  val openers = mutableListOf<Delimiter>()
  var previousEnd = 0
  for (match in UNDERSCORE_RUN.findAll(text)) {
    val start = match.range.first
    val end = start + match.value.length
    if (text.substring(previousEnd, start).contains("\n")) {
      openers.clear()
    }
    previousEnd = end
    val delimiter = Delimiter(start, end, 0)
    delimiters.add(delimiter)
    // Two UTF-16 units preserve astral letters when checking each adjacent code point.
    val before = text.substring(maxOf(0, start - 2), start)
    val after = text.substring(end, minOf(end + 2, text.length))
    val canClose = !WORD_CHAR_AT_START.containsMatchIn(after) && NON_SPACE_AT_END.containsMatchIn(before)
    var remaining = end - start
    while (canClose && remaining > 0 && openers.isNotEmpty()) {
      val opener = openers.last()
      val available = opener.end - opener.start - opener.removed
      val paired = minOf(available, remaining)
      opener.removed += paired
      delimiter.removed += paired
      remaining -= paired
      if (paired == available) openers.removeAt(openers.lastIndex)
    }
    if (remaining > 0 && !WORD_CHAR_AT_END.containsMatchIn(before) && NON_SPACE_AT_START.containsMatchIn(after)) {
      openers.add(delimiter)
    }
  }
  val out = StringBuilder()
  var from = 0
  for (delimiter in delimiters) {
    if (delimiter.removed == 0) continue
    out.append(text, from, delimiter.start)
    out.append("_".repeat(delimiter.end - delimiter.start - delimiter.removed))
    from = delimiter.end
  }
  out.append(text, from, text.length)
  return out.toString()
}

/** Every GFM delimiter cell needs at least one hyphen: `| : |` is content. */
private fun isTableSeparator(line: String): Boolean {
  val trimmed = line.trim()
  if (!trimmed.contains("-")) return false
  return trimmed.removePrefix("|").removeSuffix("|").split("|")
    .all { it.trim().matches(Regex(":?-+:?")) }
}

/** Heading, quote, list and break markers; the line's own text survives. */
private fun stripLineMarker(line: String): String {
  val stripped = line
    .replace(Regex("^\\s{0,3}#{1,6}\\s+"), "")
    .replace(Regex("^\\s*>\\s?"), "")
    .replace(Regex("^\\s*[-*+]\\s+"), "")
    .replace(Regex("^\\s*\\d+[.)]\\s+"), "")
  return if (BREAK_LINE.matches(stripped)) "" else stripped
}

private fun findInlineCodeClose(line: String, from: Int, n: Int): Int {
  var i = from
  while (i < line.length) {
    if (line[i] != '`') {
      i++
      continue
    }
    var m = 0
    while (i + m < line.length && line[i + m] == '`') m++
    if (m == n) return i
    i += m
  }
  return -1
}

/**
 * Split a row on plain pipes. Code spans and escapes arrive as payload tokens
 * (see takeInlineCode/takeEscapes), so no in-cell syntax can shield a pipe.
 */
private fun splitTableCells(line: String): String {
  val cells = mutableListOf<String>()
  val cell = StringBuilder()
  var i = 0
  while (i < line.length) {
    val ch = line[i]
    if (ch == '|') {
      cells.add(cell.toString())
      cell.setLength(0)
    } else {
      cell.append(ch)
    }
    i++
  }
  cells.add(cell.toString())
  return cells.map(String::trim).filter(String::isNotEmpty).joinToString(", ")
}

/**
 * One line per table row ("a, b"). A separator opens a table only after a
 * pipe-bearing header line; inside a table every pipe line is a data row —
 * including dash-only rows — until a no-pipe line ends it. Pipe-wrapped lines
 * still flatten leniently outside tables. Fenced code and lines carrying a
 * block marker are never table content; a quoted stand-alone row like
 * `> | a |` still flattens, while a marked separator row stays syntax.
 * Mirrors `flattenTableRows`.
 */
private fun flattenTableRows(text: String): String {
  val lines = text.split("\n")
  val out = mutableListOf<String>()
  var inTable = false
  var prevHadPipe = false
  var prevFlattened = false
  // Fenced bodies arrived stashed; an unclosed fence line stays literal here.
  for (rawLine in lines) {
    val line = stripLineMarker(rawLine)
    if (line != rawLine) {
      inTable = false
      prevHadPipe = false
      prevFlattened = false
      // A separator row stays syntax even behind a quote or list marker.
      if (!isTableSeparator(line)) {
        out.add(if (TABLE_ROW.matches(line)) splitTableCells(line) else line)
      }
      continue
    }
    if (!line.contains("|")) {
      inTable = false
      prevHadPipe = false
      prevFlattened = false
      out.add(line)
      continue
    }
    if (inTable) {
      out.add(splitTableCells(line))
      prevHadPipe = true
      prevFlattened = true
      continue
    }
    if (isTableSeparator(line)) {
      if (prevHadPipe) {
        inTable = true
        if (!prevFlattened && out.isNotEmpty()) out[out.size - 1] = splitTableCells(out.last())
      }
      continue
    }
    if (TABLE_ROW.matches(line)) {
      out.add(splitTableCells(line))
      prevFlattened = true
    } else {
      out.add(line)
      prevFlattened = false
    }
    prevHadPipe = true
  }
  return out.joinToString("\n")
}

/**
 * Reply Markdown → a single notification line. A native port of
 * `plainTextFromMarkdown`; intentionally lossy — the body is a preview,
 * not the message.
 */
internal fun markdownToPreview(markdown: String): String {
  // Payloads use a fixed one-char token alphabet: literal mark characters in
  // the source are stashed first so tokens can never collide, token length is
  // constant regardless of input, and payload count is bounded by input size —
  // an adversarial reply cannot inflate the intermediate string.
  val mark = PAYLOAD_MARK.toString()
  val markToken = "${mark}0$mark"
  val payloads = mutableListOf(mark)
  // Restored payload text is never rescanned — literal marks that come back
  // out of a payload cannot form phantom tokens. Payloads only ever contain
  // earlier tokens, so the recursion is bounded by the payload count.
  val tokenRe = Regex("$mark(\\d+)$mark")
  fun restore(s: String): String =
    tokenRe.replace(s) { m -> restore(payloads.getOrElse(m.groupValues[1].toIntOrNull() ?: -1) { "" }) }
  // A payload's text must never carry a raw mark: one could sit next to digits
  // and impersonate a token on restore. Marks are rewritten as payload-0 tokens.
  val stash = { payload: String ->
    payloads.add(payload.replace(mark, markToken))
    "$mark${payloads.size - 1}$mark"
  }
  val source = boundedPreviewSource(markdown)
  var text = source.text.replace(mark, markToken)
  text = takeFencedCode(text, stash, source.truncated)
  // Recognize the closing marker before inline formatting changes the line.
  text = ATX_CLOSING_MARKER.replace(text) { match ->
    if (source.truncated && match.range.last == text.lastIndex) match.value
    else match.groupValues[1] + match.groupValues[2] + " "
  }
  text = takeInlineCode(text, stash)
  text = takeEscapes(text, stash)
  text = takeLinks(text)
  // Autolinks may contain stashed escapes; flatten only those literal payloads.
  text = AUTOLINK_URL.replace(text) { m -> stash(restore(m.groupValues[1])) }
  text = AUTOLINK_EMAIL.replace(text) { m -> stash(restore(m.groupValues[1])) }
  text = stripUnderscoreEmphasis(stripHtmlTags(text))
  // Table rows keep only their cells; a separator row is pure syntax.
  // flattenTableRows also strips heading/list/quote/break markers per line so
  // it can see them: a marked line interrupts the table instead of becoming a
  // phantom row, while its stripped text still previews. Runs before the
  // emphasis strips so "| **a** |" still reads "a".
  text = flattenTableRows(text)
    .replace(Regex("\\*\\*(.*?)\\*\\*"), "$1")
    .replace(Regex("\\*([^*\\n]+)\\*"), "$1")
    .replace(Regex("~~(.*?)~~"), "$1")
  return restore(text).replace(Regex("\\s+"), " ").trim()
}

internal fun rpc(
  endpoint: String,
  token: String,
  spaceId: String,
  headers: String,
  procedure: String,
  input: JSONObject,
): JSONObject {
  if (!isAllowedNotificationEndpoint(endpoint)) throw IOException("Disallowed notification endpoint")
  val connection = URL("$endpoint/rpc/$procedure").openConnection() as HttpURLConnection
  return try {
    connection.requestMethod = "POST"
    connection.connectTimeout = 8_000
    connection.readTimeout = 15_000
    connection.doOutput = true
    // An access proxy in front of the server answers a refused request with a redirect to its login
    // page; following it would read that page as the server's answer.
    connection.instanceFollowRedirects = false
    serverHeaders(headers).forEach { (name, value) -> connection.setRequestProperty(name, value) }
    connection.setRequestProperty("Content-Type", "application/json")
    connection.setRequestProperty("Origin", "rakazo://")
    connection.setRequestProperty("Authorization", "Bearer $token")
    if (spaceId.isNotBlank()) {
      connection.setRequestProperty("x-rakazo-space-id", spaceId)
    }
    connection.outputStream.use {
      it.write(JSONObject().put("json", input).toString().toByteArray(Charsets.UTF_8))
    }
    val status = connection.responseCode
    if (status !in 200..299) throw ApiException(status)
    val body = connection.inputStream.use { stream ->
      val bytes = ByteArrayOutputStream()
      val buffer = ByteArray(8_192)
      while (true) {
        val count = stream.read(buffer, 0, minOf(buffer.size, MAX_RPC_RESPONSE_BYTES - bytes.size() + 1))
        if (count == -1) break
        if (bytes.size() + count > MAX_RPC_RESPONSE_BYTES) throw IOException("Server response too large")
        bytes.write(buffer, 0, count)
      }
      bytes.toString(Charsets.UTF_8.name())
    }
    val root = try {
      JSONObject(body)
    } catch (_: JSONException) {
      throw IOException("Invalid server response")
    }
    root.optJSONObject("json") ?: throw IOException("Invalid server response")
  } finally {
    connection.disconnect()
  }
}

/** The saved headers; a value that is not a JSON object of strings sends none. */
internal fun serverHeaders(headers: String): Map<String, String> {
  if (headers.isBlank()) return emptyMap()
  val root = try {
    JSONObject(headers)
  } catch (_: JSONException) {
    return emptyMap()
  }
  return root.keys().asSequence().mapNotNull { name ->
    (root.opt(name) as? String)?.let { name to it }
  }.toMap()
}

internal fun JSONObject.requiredString(name: String): String =
  optString(name).takeIf(String::isNotBlank) ?: throw IOException("Invalid server response")

internal fun JSONObject.optionalString(name: String): String? =
  if (isNull(name)) null else optString(name).takeIf(String::isNotBlank)

internal fun localizedContext(base: Context, tag: String): Context {
  if (tag.isBlank()) return base
  val configuration = Configuration(base.resources.configuration)
  configuration.setLocale(Locale.forLanguageTag(tag))
  return base.createConfigurationContext(configuration)
}

internal fun createRakazoChannels(base: Context) {
  if (Build.VERSION.SDK_INT < 26) return
  val context = localizedContext(base, NotificationStorage(base).locale)
  listOf(
    NotificationChannel(
      Channels.LIVE,
      context.getString(R.string.rakazo_channel_live),
      NotificationManager.IMPORTANCE_LOW,
    ),
    NotificationChannel(
      Channels.MESSAGES,
      context.getString(R.string.rakazo_channel_messages),
      NotificationManager.IMPORTANCE_DEFAULT,
    ),
    NotificationChannel(
      Channels.SCHEDULED,
      context.getString(R.string.rakazo_channel_scheduled),
      NotificationManager.IMPORTANCE_DEFAULT,
    ),
    NotificationChannel(
      Channels.ATTENTION,
      context.getString(R.string.rakazo_channel_attention),
      NotificationManager.IMPORTANCE_HIGH,
    ),
  ).forEach(context.getSystemService(NotificationManager::class.java)::createNotificationChannel)
}
