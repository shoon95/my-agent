package com.rakazo.notifications

import android.app.Notification
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Base64
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap

/**
 * 봇 얼굴과 이름, 메시지로 그린다. 서버의 푸시와 폰이 직접 확인한 소식이 함께 쓴다.
 *
 * 알림을 메시지로 표시하지 않는다(`CATEGORY_MESSAGE`, `MessagingStyle`, 대화 바로가기). 후후처럼 문자를 대신 보여
 * 주는 앱이 그 표시를 보고 문자로 여겨 큰 창을 띄우는 것으로 보인다.
 */
internal object ChatNotice {
  private const val MAX_AVATAR_CHARS = 1400
  private const val MAX_AVATAR_PIXELS = 96

  /** 제목에 봇 이름이 없으면(그룹) 글 앞에 이름을 둔다. 가린 알림은 보낸 이가 없어 정해진 말만 남는다. */
  fun line(shown: NotificationCopy): String =
    shown.sender?.name?.takeIf { it !in shown.title }?.let { "$it: ${shown.body}" } ?: shown.body

  fun draw(builder: Notification.Builder, shown: NotificationCopy) {
    val line = line(shown)
    builder.setContentTitle(shown.title).setContentText(line).setStyle(Notification.BigTextStyle().bigText(line))
    shown.sender?.let { portrait(it.avatar) }?.let(builder::setLargeIcon)
  }

  private fun portrait(encoded: String): Bitmap? = runCatching {
    if (encoded.isBlank() || encoded.length > MAX_AVATAR_CHARS) return@runCatching null
    val bytes = Base64.decode(encoded, Base64.DEFAULT)
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth !in 1..MAX_AVATAR_PIXELS || bounds.outHeight !in 1..MAX_AVATAR_PIXELS) null
    else BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
  }.getOrNull()
}

/** 폰이 직접 확인한 소식에 넣을 봇 얼굴. 받지 못해도 한동안 다시 묻지 않고 얼굴 없이 알린다. */
internal class Portraits(private val now: () -> Long = System::currentTimeMillis) {
  private class Kept(val avatar: String, val at: Long)
  private val kept = ConcurrentHashMap<String, Kept>()

  /** 네트워크를 기다리는 동안에도 [known]은 막히지 않는다. 알림은 [sessionLock] 안에서 그것을 부른다. */
  fun load(botId: String, fetch: () -> String?) {
    if (kept[botId]?.let { now() - it.at in 0 until KEEP_MS } == true) return
    kept[botId] = Kept(runCatching(fetch).getOrNull().orEmpty(), now())
  }

  fun known(botId: String): String = kept[botId]?.avatar.orEmpty()

  private companion object {
    const val KEEP_MS = 10 * 60_000L
  }
}

private const val MAX_PORTRAIT_BYTES = 1050

/** 서버가 푸시에 넣는 것과 같은 작은 얼굴. 옛 서버에는 없다. */
internal fun fetchPortrait(endpoint: String, token: String, spaceId: String, headers: String, botId: String): String? {
  if (!isAllowedNotificationEndpoint(endpoint)) return null
  val path = "/api/v1/bot-avatars/${Uri.encode(spaceId)}/${Uri.encode(botId)}/small"
  val connection = URL(endpoint.trimEnd('/') + path).openConnection() as HttpURLConnection
  return try {
    connection.connectTimeout = 3_000
    connection.readTimeout = 3_000
    connection.instanceFollowRedirects = false
    serverHeaders(headers).forEach { (name, value) -> connection.setRequestProperty(name, value) }
    connection.setRequestProperty("Authorization", "Bearer $token")
    if (connection.responseCode != 200) return null
    val bytes = connection.inputStream.use { it.readNBytesUpTo(MAX_PORTRAIT_BYTES + 1) }
    if (bytes.size > MAX_PORTRAIT_BYTES) throw IOException("Portrait too large")
    Base64.encodeToString(bytes, Base64.NO_WRAP)
  } finally {
    connection.disconnect()
  }
}

/** `InputStream.readNBytes`는 안드로이드 13부터 있다. */
private fun java.io.InputStream.readNBytesUpTo(limit: Int): ByteArray {
  val buffer = ByteArray(limit)
  var size = 0
  while (size < limit) {
    val count = read(buffer, size, limit - size)
    if (count == -1) break
    size += count
  }
  return buffer.copyOf(size)
}
