package com.rakazo.notifications

import android.app.Notification

/**
 * 봇 이름과 메시지만 그린다. 서버의 푸시와 폰이 직접 확인한 소식이 함께 쓴다.
 *
 * 알림을 메시지로 표시하지 않는다(`CATEGORY_MESSAGE`, `MessagingStyle`, 대화 바로가기). 후후처럼 문자를 대신 보여
 * 주는 앱이 그 표시를 보고 문자로 여겨 큰 창을 띄우는 것으로 보인다.
 */
internal object ChatNotice {
  /** 제목에 봇 이름이 없으면(그룹) 글 앞에 이름을 둔다. 가린 알림은 보낸 이가 없어 정해진 말만 남는다. */
  fun line(shown: NotificationCopy): String =
    shown.sender?.name?.takeIf { it !in shown.title }?.let { "$it: ${shown.body}" } ?: shown.body

  fun draw(builder: Notification.Builder, shown: NotificationCopy) {
    val line = line(shown)
    builder.setContentTitle(shown.title).setContentText(line).setStyle(Notification.BigTextStyle().bigText(line))
  }
}
