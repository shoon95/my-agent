package com.rakazo.notifications

import android.app.Notification
import android.app.NotificationManager
import android.content.Context

internal data class NotificationSender(val id: String, val name: String)

/**
 * 대화 알림이 보여 주는 말과 보낸 이.
 *
 * 띄울 때 메시지로 표시하지 않는다(`CATEGORY_MESSAGE`, `MessagingStyle`). 후후처럼 문자를 대신 보여 주는 앱이 그
 * 표시를 보고 문자로 여겨 큰 창을 띄우는 것으로 보인다.
 */
internal data class NotificationCopy(
  val title: String,
  val body: String,
  val channel: String,
  val sender: NotificationSender? = null,
) {
  /** 종류만 알리는 정해진 말. 나중에 더한 항목이 새지 않게 `copy`를 쓰지 않는다. */
  fun hidden(say: (Int) -> String) = NotificationCopy(
    title = say(
      when (channel) {
        Channels.LIVE -> R.string.rakazo_live_working
        Channels.SCHEDULED -> R.string.rakazo_channel_scheduled
        Channels.ATTENTION -> R.string.rakazo_channel_attention
        else -> R.string.rakazo_hidden_message
      },
    ),
    body = say(R.string.rakazo_hidden_open),
    channel = channel,
  )
}

/** 봇의 답장은 봇 이름과 메시지만 보인다. 그룹이면 그룹 이름 아래 글 앞에 이름을 둔다. */
internal fun replyCopy(run: RunRecord, body: String) = NotificationCopy(
  title = run.groupName ?: run.botName,
  body = if (run.groupName == null) body else "${run.botName}: $body",
  channel = if (run.trigger == "routine") Channels.SCHEDULED else Channels.MESSAGES,
)

internal fun attentionCopy(context: Context, run: RunRecord): NotificationCopy {
  val title = when (run.status) {
    "failed" -> R.string.rakazo_attention_failed
    "waiting_takeover" -> R.string.rakazo_attention_takeover
    else -> R.string.rakazo_attention_input
  }
  return NotificationCopy(context.getString(title, run.botName), run.prompt, Channels.ATTENTION)
}

/** 비서의 알림은 정해진 말만 쓰고, 전화는 누구인지 알아야 받는다. 그 밖의 것은 누가 그렸는지 몰라도 내용이 있다고 본다. */
internal fun mayCarryContent(tag: String?, category: String?): Boolean =
  tag != PersonalMail.TAG && tag != PersonalNotices.TAG && category != Notification.CATEGORY_CALL

/**
 * 이 폰의 알림이 이름과 메시지를 보여도 되는지. 앱 잠금은 앱만 안다. 앱은 잠금을 끄면 이 값도 되돌린다.
 * 값을 읽고 띄우는 것과 바꾸고 거두는 것은 [sessionLock] 안에서 해, 가린 뒤에 내용이 뜨지 않는다.
 */
internal object NotificationContent {
  fun allowed(context: Context, copy: NotificationCopy): NotificationCopy {
    val storage = NotificationStorage(context)
    if (storage.showsContent) return copy
    val words = localizedContext(context, storage.locale)
    return copy.hidden { words.getString(it) }
  }

  /** 가리면 이미 떠 있는 내용도 거둔다. 앱을 연 채로만 바꾸므로 거둔 소식은 앱 안에 보인다. */
  fun setShown(context: Context, shown: Boolean) {
    synchronized(sessionLock) {
      val storage = NotificationStorage(context)
      if (shown && storage.showsContent) return // 잠금이 꺼진 앱은 켤 때마다 부른다.
      storage.showsContent = shown
      if (!shown) {
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.activeNotifications
          .filter { mayCarryContent(it.tag, it.notification.category) }
          .forEach { manager.cancel(it.tag, it.id) }
      }
    }
    RakazoNotificationService.start(context, resetToken = false, action = RakazoNotificationService.ACTION_CONTENT_CHANGED)
    RakazoCallService.redraw() // 이름을 빼지 못하면 설정 화면이 안다.
  }
}
