package com.rakazo.notifications

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Log
import com.rakazo.screencover.RakazoScreenCoverModule
import org.json.JSONObject

internal enum class PushDisposition { EXPO, DROP, POST }

/**
 * Builds that register sender support get message pushes as data only, because Expo's
 * notification messages bypass app code in the background. Anything without that copy is
 * left to Expo.
 */
internal object SenderPush {
  /** Its own ID per thread, as Expo's had, so the poller's fallback post never replaces it. */
  fun notificationId(threadId: String) = "push:$threadId".hashCode()

  /**
   * Decides a message push without Android calls, so the policy stays unit-testable. A Rakazo
   * push with no stored session belongs to an account that signed out or left for another
   * server; it is dropped here, because handing it back to Expo would still show it.
   */
  fun disposition(
    data: JSONObject,
    hasSession: () -> Boolean,
    openThread: () -> Boolean,
    foreground: () -> Boolean,
  ): PushDisposition {
    if (data.optString("notificationTitle").isBlank()) return PushDisposition.EXPO
    if (data.optString("botId").isBlank()) return PushDisposition.EXPO
    if (data.optString("threadId").isBlank()) return PushDisposition.EXPO
    if (!hasSession()) return PushDisposition.DROP
    if (openThread()) return PushDisposition.DROP
    // Matches the app's foreground handler: finished work is already on screen.
    if (data.optString("kind") == "completion" && foreground()) return PushDisposition.DROP
    return PushDisposition.POST
  }

  fun present(context: Context, data: JSONObject): Boolean {
    val foreground by lazy { inForeground() }
    val session = RakazoNotificationService.sessionEpoch
    return when (
      disposition(
        data,
        { NotificationStorage(context).token.isNotBlank() },
        { RakazoNotificationService.isOpenThread(data.optString("botId"), data.optString("threadId")) },
        { foreground },
      )
    ) {
      PushDisposition.EXPO -> false
      PushDisposition.DROP -> true
      PushDisposition.POST ->
        runCatching {
            if (data.optBoolean("afterQuietHours")) QuietNews(AndroidQuietPhone(context)).pushed()
            synchronized(sessionLock) {
              // 로그인을 확인한 뒤 로그아웃했으면 거둔 이름과 얼굴을 다시 띄우지 않는다.
              if (session == RakazoNotificationService.sessionEpoch) post(context, data, data.optString("botId"), data.optString("threadId"), foreground)
            }
          }
          .onFailure { Log.w("RakazoSenderPush", "Could not post push", it) }
          .isSuccess
    }
  }

  internal fun shouldPlaySound(data: JSONObject, foreground: Boolean): Boolean =
    !foreground && data.optBoolean("notificationSound")

  private fun post(
    context: Context,
    data: JSONObject,
    botId: String,
    threadId: String,
    foreground: Boolean,
  ) {
    val shown = NotificationContent.allowed(context, copy(data))
    // Like the app's foreground handler, a push that arrives while the app is open stays quiet.
    val channel = if (foreground && Build.VERSION.SDK_INT < 31) Channels.LIVE else shown.channel
    createRakazoChannels(context)
    @Suppress("DEPRECATION")
    val builder = (if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, channel) else Notification.Builder(context))
      .setSmallIcon(R.drawable.ic_rakazo_notification)
      .setContentTitle(shown.title)
      .setContentText(shown.body)
      .setStyle(Notification.BigTextStyle().bigText(shown.body))
      .setContentIntent(
        PendingIntent.getActivity(
          context,
          threadId.hashCode(),
          openThread(context, data, botId, threadId, data.optString("messageId")),
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        ),
      )
      .setAutoCancel(true)
      .setCategory(Notification.CATEGORY_MESSAGE)
      .apply { if (data.has("notificationBadge")) setNumber(data.optInt("notificationBadge")) }
      .apply {
        if (!shouldPlaySound(data, foreground)) withoutSound()
        else if (Build.VERSION.SDK_INT < 26) setDefaults(Notification.DEFAULT_SOUND)
      }
      .addExtras(Bundle().apply {
        putString("rakazo.botId", botId)
        putString("rakazo.threadId", threadId)
        data.optString("runId").takeIf(String::isNotBlank)?.let { putString(RakazoNotificationService.EXTRA_RUN_ID, it) }
        data.optString("groupId").takeIf(String::isNotBlank)?.let { putString("rakazo.groupId", it) }
      })
    // 바로가기는 오래 남으므로 이번 답이 아니라 봇의 본 대화를 연다. 곁가지는 끝나면 없어져 만들지 않는다.
    val chat = if (data.optString("groupId").isBlank() && data.optString("sideThreadId").isBlank()) openThread(context, data, botId, threadId, messageId = "") else null
    ChatNotice.draw(context, builder, shown, threadId, chat, System.currentTimeMillis())
    context.getSystemService(NotificationManager::class.java).notify(notificationId(threadId), builder.build())
  }

  internal fun copy(data: JSONObject): NotificationCopy {
    val sender = data.optJSONObject("sender")
    val name = sender?.optString("name").orEmpty()
    val title = data.optString("notificationTitle")
    return NotificationCopy(
      // 서버는 끝난 답을 영어로 "… finished"라고 보낸다. 메신저에서는 이름만으로 충분하다.
      title = if (title == "$name finished") name else title,
      body = data.optString("notificationBody"),
      channel = if (data.optString("kind") in setOf("help", "takeover", "failure")) Channels.ATTENTION else Channels.MESSAGES,
      sender = if (sender == null || name.isBlank()) null
        else NotificationSender(sender.optString("botId").ifBlank { name }, name, sender.optString("avatar")),
    )
  }

  private fun openThread(context: Context, data: JSONObject, botId: String, threadId: String, messageId: String): Intent {
    val groupId = data.optString("groupId")
    val owner = if (groupId.isNotBlank()) "group-thread?groupId=${Uri.encode(groupId)}" else "thread?botId=${Uri.encode(botId)}"
    // 곁가지(임시 대화 포함)의 알림은 봇의 본 대화가 아니라 그 대화를 연다.
    val sideThreadId = data.optString("sideThreadId")
    val sideParam = if (sideThreadId.isNotBlank()) "&sideThreadId=${Uri.encode(sideThreadId)}" else ""
    val messageParam = if (messageId.isNotBlank()) "&messageId=${Uri.encode(messageId)}" else ""
    val link = "rakazo://$owner&spaceId=${Uri.encode(data.optString("spaceId"))}&threadId=${Uri.encode(threadId)}$sideParam$messageParam"
    return Intent(Intent.ACTION_VIEW, Uri.parse(link)).setPackage(context.packageName).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
  }

  /** 앱 잠금이 덮고 있으면 앱이 떠 있어도 답이 보이지 않으므로 앞에 있지 않은 것으로 본다. */
  private fun inForeground(): Boolean {
    if (RakazoScreenCoverModule.covered) return false
    val process = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(process)
    return process.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }
}
