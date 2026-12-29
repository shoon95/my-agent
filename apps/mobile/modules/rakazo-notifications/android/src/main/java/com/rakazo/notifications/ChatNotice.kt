package com.rakazo.notifications

import android.app.Notification
import android.app.Person
import android.content.Context
import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.util.Base64
import android.util.Log
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap

/** 메신저처럼 봇 얼굴과 이름, 메시지로 그린다. 서버의 푸시와 폰이 직접 확인한 소식이 함께 쓴다. */
internal object ChatNotice {
  private const val TAG = "RakazoChatNotice"
  private const val MAX_AVATAR_CHARS = 1400
  private const val MAX_AVATAR_PIXELS = 96
  private const val SHORTCUT = "chat:"

  /** 이름 위에 따로 보일 말. 그룹 이름이나 도움이 필요한 까닭이고, 봇 이름뿐이면 없다. */
  fun heading(copy: NotificationCopy): String? = copy.title.takeIf { it != copy.sender?.name }

  /**
   * 가린 알림은 보낸 이가 없어 정해진 말만 남는다. 그리지 못하면 제목과 글만 있는 알림이 뜬다.
   * [open]은 봇의 본 대화를 여는 것이고, 그룹과 곁가지면 없다. 바로가기에는 한 봇의 이름과 얼굴만 들어간다.
   */
  fun draw(context: Context, builder: Notification.Builder, shown: NotificationCopy, threadId: String, open: Intent?, at: Long) {
    val sender = shown.sender ?: return
    runCatching {
      val portrait = portrait(sender.avatar)
      portrait?.let(builder::setLargeIcon)
      val heading = heading(shown)
      if (Build.VERSION.SDK_INT < 28) {
        // 보낸 이를 따로 그리지 못하는 폰에서는 글 앞에 이름을 둔다.
        if (heading != null) "${sender.name}: ${shown.body}".let {
          builder.setContentText(it).setStyle(Notification.BigTextStyle().bigText(it))
        }
        return
      }
      val person = Person.Builder()
        .setName(sender.name)
        .setKey(sender.id)
        .apply { portrait?.let { setIcon(Icon.createWithBitmap(it)) } }
        .build()
      val user = Person.Builder().setName(context.applicationInfo.loadLabel(context.packageManager)).build()
      builder.setStyle(
        Notification.MessagingStyle(user).addMessage(shown.body, at, person)
          .setConversationTitle(heading).setGroupConversation(heading != null),
      )
      if (Build.VERSION.SDK_INT >= 30 && open != null) builder.setShortcutId(shortcut(context, person, portrait, threadId, open))
    }.onFailure { Log.w(TAG, "Posting without the sender", it) }
  }

  /** 안드로이드 11부터는 바로가기가 있는 대화만 메신저 대화로 보고 앱 아이콘 자리에 얼굴을 크게 그린다. */
  private fun shortcut(context: Context, person: Person, portrait: Bitmap?, threadId: String, open: Intent): String {
    val id = SHORTCUT + threadId
    val info = ShortcutInfo.Builder(context, id)
      .setShortLabel(person.name!!)
      .setLongLived(true)
      .setPerson(person)
      .setIntent(open)
      .apply { portrait?.let { setIcon(Icon.createWithBitmap(it)) } }
      .build()
    context.getSystemService(ShortcutManager::class.java).pushDynamicShortcut(info)
    return id
  }

  /** 바로가기에도 봇 이름과 얼굴이 있어, 로그아웃하거나 알림 내용을 가리면 함께 거둔다. */
  fun forget(context: Context) {
    if (Build.VERSION.SDK_INT < 30) return
    runCatching {
      val shortcuts = context.getSystemService(ShortcutManager::class.java)
      val ids = shortcuts.getShortcuts(ShortcutManager.FLAG_MATCH_DYNAMIC or ShortcutManager.FLAG_MATCH_CACHED)
        .map { it.id }.filter { it.startsWith(SHORTCUT) }
      if (ids.isNotEmpty()) shortcuts.removeLongLivedShortcuts(ids)
      // 홈 화면에 고정한 것은 앱이 떼지 못한다. 이름과 얼굴을 앱의 것으로 바꾸고 눌리지 않게 한다.
      val pinned = shortcuts.getShortcuts(ShortcutManager.FLAG_MATCH_PINNED).map { it.id }.filter { it.startsWith(SHORTCUT) }
      if (pinned.isEmpty()) return
      val app = context.applicationInfo
      shortcuts.updateShortcuts(
        pinned.map {
          ShortcutInfo.Builder(context, it)
            .setShortLabel(app.loadLabel(context.packageManager))
            .setIcon(Icon.createWithResource(context, app.icon))
            .build()
        },
      )
      shortcuts.disableShortcuts(pinned)
    }.onFailure { Log.w(TAG, "Could not remove chat shortcuts", it) }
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
