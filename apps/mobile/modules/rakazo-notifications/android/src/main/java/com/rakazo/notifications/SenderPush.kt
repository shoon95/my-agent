package com.rakazo.notifications

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Base64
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
  private const val MAX_AVATAR_CHARS = 1400
  private const val MAX_AVATAR_PIXELS = 96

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
              post(context, data, data.optString("botId"), data.optString("threadId"), foreground)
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
      .setContentIntent(openThread(context, data, botId, threadId))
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
    runCatching { addSender(context, builder, shown) }
      .onFailure { Log.w("RakazoSenderPush", "Posting without the sender", it) }
    context.getSystemService(NotificationManager::class.java).notify(notificationId(threadId), builder.build())
  }

  internal fun copy(data: JSONObject): NotificationCopy {
    val sender = data.optJSONObject("sender")
    val name = sender?.optString("name").orEmpty()
    return NotificationCopy(
      title = data.optString("notificationTitle"),
      body = data.optString("notificationBody"),
      channel = if (data.optString("kind") in setOf("help", "takeover", "failure")) Channels.ATTENTION else Channels.MESSAGES,
      sender = if (sender == null || name.isBlank()) null
        else NotificationSender(sender.optString("botId").ifBlank { name }, name, sender.optString("avatar")),
    )
  }

  private fun addSender(context: Context, builder: Notification.Builder, shown: NotificationCopy) {
    val sender = shown.sender ?: return
    val portrait = portrait(sender.avatar)
    portrait?.let(builder::setLargeIcon)
    if (Build.VERSION.SDK_INT < 28) return
    val person = Person.Builder()
      .setName(sender.name)
      .setKey(sender.id)
      .apply { portrait?.let { setIcon(Icon.createWithBitmap(it)) } }
      .build()
    val user = Person.Builder().setName(context.applicationInfo.loadLabel(context.packageManager)).build()
    // The title says why it alerted ("… failed"), so it stays as the heading above the sender.
    val style = Notification.MessagingStyle(user).addMessage(shown.body, System.currentTimeMillis(), person)
      .setConversationTitle(shown.title).setGroupConversation(true)
    builder.setStyle(style)
  }

  private fun portrait(encoded: String): Bitmap? = runCatching {
    if (encoded.isBlank() || encoded.length > MAX_AVATAR_CHARS) return@runCatching null
    val bytes = Base64.decode(encoded, Base64.DEFAULT)
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth !in 1..MAX_AVATAR_PIXELS || bounds.outHeight !in 1..MAX_AVATAR_PIXELS) null
    else BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
  }.getOrNull()

  private fun openThread(context: Context, data: JSONObject, botId: String, threadId: String): PendingIntent {
    val groupId = data.optString("groupId")
    val owner = if (groupId.isNotBlank()) "group-thread?groupId=${Uri.encode(groupId)}" else "thread?botId=${Uri.encode(botId)}"
    // 곁가지(임시 대화 포함)의 알림은 봇의 본 대화가 아니라 그 대화를 연다.
    val sideThreadId = data.optString("sideThreadId")
    val sideParam = if (sideThreadId.isNotBlank()) "&sideThreadId=${Uri.encode(sideThreadId)}" else ""
    val messageId = data.optString("messageId")
    val messageParam = if (messageId.isNotBlank()) "&messageId=${Uri.encode(messageId)}" else ""
    val link = "rakazo://$owner&spaceId=${Uri.encode(data.optString("spaceId"))}&threadId=${Uri.encode(threadId)}$sideParam$messageParam"
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(link)).setPackage(context.packageName).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    return PendingIntent.getActivity(
      context,
      threadId.hashCode(),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  /** 앱 잠금이 덮고 있으면 앱이 떠 있어도 답이 보이지 않으므로 앞에 있지 않은 것으로 본다. */
  private fun inForeground(): Boolean {
    if (RakazoScreenCoverModule.covered) return false
    val process = ActivityManager.RunningAppProcessInfo()
    ActivityManager.getMyMemoryState(process)
    return process.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
  }
}
