package com.rakazo.notifications

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PersistableBundle

private const val JOB = 0x71756965
private const val HELD = "quiet_news"
private const val END = "end"
private const val SUMMARY = "rakazo.quietNews"
/** 서버의 묶음 푸시가 먼저 올 틈. 오면 이 폰은 알리지 않는다. */
private const val PUSH_FIRST_MS = 60_000L

internal class AndroidQuietPhone(private val context: Context) : QuietPhone {
  private val storage by lazy { NotificationStorage(context) }
  private val jobs = context.getSystemService(JobScheduler::class.java)
  private val manager = context.getSystemService(NotificationManager::class.java)
  // 로그아웃하면 서비스가 이 저장소를 비운다.
  private val state = context.getSharedPreferences(RakazoNotificationService.STATE_PREFERENCES, Context.MODE_PRIVATE)

  override val now get() = System.currentTimeMillis()

  override var held: HeldNews
    get() = HeldNews.read(state.getString(HELD, null))
    set(value) = state.edit().putString(HELD, value.json()).apply()

  override val settings get() = storage.settings

  override val session get() = RakazoNotificationService.sessionEpoch

  override val pendingEnd get() = jobs.getPendingJob(JOB)?.extras?.getLong(END)

  override fun wake(end: Long) {
    jobs.schedule(
      JobInfo.Builder(JOB, ComponentName(context, QuietHoursEndJob::class.java))
        .setMinimumLatency(end - now + PUSH_FIRST_MS)
        .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
        .setPersisted(true)
        .setExtras(PersistableBundle().apply { putLong(END, end) })
        .build(),
    )
  }

  override fun runs(spaceId: String, filter: String): RunPage {
    if (!storage.settings.liveConnection || storage.token.isBlank()) throw ApiException(401)
    return runs(storage.endpoint, storage.token, spaceId, storage.headers, filter)
  }

  override fun shows(run: RunRecord) = shown {
    it.getString(RakazoNotificationService.EXTRA_RUN_ID) == run.runId ||
      it.getString(RakazoNotificationService.EXTRA_NOTICE) == run.notice
  }.isNotEmpty()

  override fun clearSummary() = shown { it.getBoolean(SUMMARY) }.forEach { manager.cancel(it.id) }

  private fun shown(match: (Bundle) -> Boolean) =
    manager.activeNotifications.filter { match(it.notification.extras) }

  override fun showSummary(unread: List<RunRecord>) {
    val first = unread.first()
    // 서버의 묶음 푸시와 같은 번호라, 그 대화를 열면 함께 사라진다.
    val id = SenderPush.notificationId(first.threadId)
    val chat = Intent(Intent.ACTION_VIEW, Uri.parse(chatLink(first) { Uri.encode(it) }))
      .setPackage(context.packageName)
      .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    createRakazoChannels(context)
    val channel = if (needsUser(first)) Channels.ATTENTION else Channels.MESSAGES
    val copy = localizedContext(context, storage.locale)
    @Suppress("DEPRECATION")
    val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, channel) else Notification.Builder(context)
    val notification = builder
      .withoutSound()
      .setSmallIcon(R.drawable.ic_rakazo_notification)
      .setContentTitle(copy.getString(R.string.rakazo_quiet_over))
      .setContentText(copy.getString(R.string.rakazo_quiet_chats, unread.size))
      .setContentIntent(
        PendingIntent.getActivity(context, id, chat, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE),
      )
      .addExtras(Bundle().apply { putBoolean(SUMMARY, true) })
      .setAutoCancel(true)
      .setCategory(Notification.CATEGORY_MESSAGE)
      .build()
    manager.notify(id, notification)
  }
}

/** 방해 금지 시간이 끝나고 네트워크가 있을 때 폰이 한 번 돌린다. 서비스가 꺼졌거나 폰을 껐다 켜도 돈다. */
class QuietHoursEndJob : JobService() {
  override fun onStartJob(params: JobParameters): Boolean {
    Thread {
      val told = runCatching { QuietNews(AndroidQuietPhone(this)).tell() }.isSuccess
      // 못 물었으면 간격을 늘려 가며 다시 돈다.
      jobFinished(params, !told)
    }.start()
    return true
  }

  override fun onStopJob(params: JobParameters) = true
}
