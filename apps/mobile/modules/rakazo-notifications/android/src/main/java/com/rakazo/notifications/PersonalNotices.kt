package com.rakazo.notifications

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build

/** 비서가 먼저 알리는 소식의 종류. 신호에는 종류와 번호만 오고, 문구와 여는 화면은 앱이 정한다. */
internal enum class NoticeKind(
  val wire: String,
  val channel: String,
  val title: String,
  val text: String,
  val action: String,
  val link: String,
) {
  CONNECTION(
    wire = "connection",
    channel = "연결 끊김",
    title = "다시 연결할 곳이 있어요",
    text = "연결이 끊겨 비서가 일을 이어 가지 못하고 있어요.",
    action = "다시 연결",
    link = "shoonagent://today?section=connections",
  ),
  MORNING(
    wire = "morning",
    channel = "아침 브리핑",
    title = "아침 브리핑이 왔어요",
    text = "오늘 챙길 것을 모아 두었어요.",
    action = "오늘 보기",
    link = "shoonagent://today",
  ),
  MEETING(
    wire = "meeting",
    channel = "회의 전 준비물",
    title = "곧 시작할 일정이 있어요",
    text = "시작하기 전에 볼 것을 모아 두었어요.",
    action = "준비물 보기",
    link = "shoonagent://today",
  ),
  ATTEND(
    wire = "attend",
    channel = "회의 참가 질문",
    title = "곧 시작할 회의에 들어갈까요?",
    text = "시작하기 전에 답하지 않으면 들어가지 않아요.",
    action = "답하기",
    link = "shoonagent://today",
  ),
  SUGGESTION(
    wire = "suggestion",
    channel = "비서의 제안",
    title = "비서가 제안할 것이 있어요",
    text = "다음에 하면 좋을 일을 골라 두었어요.",
    action = "제안 보기",
    link = "shoonagent://today",
  ),
}

/** id가 없으면 그 종류의 알림을 거둔다. */
internal data class NoticeSignal(val kind: NoticeKind, val id: String?) {
  companion object {
    private val line = Regex("data: ([a-z]+):(clear|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})")

    /** 이 앱이 모르는 종류는 null이다. */
    fun parse(value: String): NoticeSignal? {
      val (wire, id) = line.matchEntire(value)?.destructured ?: return null
      val kind = NoticeKind.entries.find { it.wire == wire } ?: return null
      return NoticeSignal(kind, id.takeUnless { it == "clear" })
    }
  }
}

internal object PersonalNotices {
  internal const val TAG = "personal.notice"

  private fun prefs(context: Context) = context.getSharedPreferences(TAG, Context.MODE_PRIVATE)

  fun deliver(context: Context, signal: NoticeSignal) {
    val (kind, id) = signal
    val manager = requireNotNull(context.getSystemService(NotificationManager::class.java))
    if (id == null) {
      manager.cancel(TAG, kind.ordinal)
      prefs(context).edit().remove(kind.wire).commit()
      return
    }
    // 두 곳이 끊겼다가 하나만 돌아오면 먼저 알린 번호가 다시 온다. 그때는 울리지 않는다.
    val seen = prefs(context).getStringSet(kind.wire, null).orEmpty()
    if (id in seen || !manager.areNotificationsEnabled()) return
    val channel = "$TAG.${kind.wire}"
    if (Build.VERSION.SDK_INT >= 26) {
      manager.createNotificationChannel(
        NotificationChannel(channel, kind.channel, NotificationManager.IMPORTANCE_DEFAULT),
      )
      if (manager.getNotificationChannel(channel)?.importance == NotificationManager.IMPORTANCE_NONE) return
    }
    val open = PendingIntent.getActivity(
      context,
      0,
      Intent(Intent.ACTION_VIEW, Uri.parse(kind.link)).setPackage(context.packageName)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    @Suppress("DEPRECATION")
    val builder =
      if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, channel) else Notification.Builder(context)
    manager.notify(
      TAG,
      kind.ordinal,
      builder.setSmallIcon(R.drawable.ic_rakazo_notification)
        .setVisibility(Notification.VISIBILITY_PRIVATE)
        .setAutoCancel(true)
        // 묶음 이름이 없으면 Android가 "비서와 연결됨"과 한 묶음으로 접고, 누르면 이 화면 대신 앱만 연다.
        .setGroup(channel)
        .setContentTitle(kind.title)
        .setContentText(kind.text)
        .setContentIntent(open)
        .addAction(Notification.Action.Builder(null as Icon?, kind.action, open).build())
        .build(),
    )
    prefs(context).edit().putStringSet(kind.wire, seen + id).commit()
  }

  fun clear(context: Context) {
    prefs(context).edit().clear().commit()
    val manager = context.getSystemService(NotificationManager::class.java)
    NoticeKind.entries.forEach { manager?.cancel(TAG, it.ordinal) }
  }
}
