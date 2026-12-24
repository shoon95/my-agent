package com.rakazo.notifications

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal data class NotificationSettings(
  val liveConnection: Boolean = false,
  val messages: Boolean = true,
  val scheduledTasks: Boolean = true,
  val needsAttention: Boolean = true,
) {
  fun toMap() = mapOf(
    "liveConnection" to liveConnection,
    "messages" to messages,
    "scheduledTasks" to scheduledTasks,
    "needsAttention" to needsAttention,
  )

  companion object {
    fun fromMap(value: Map<String, Boolean>) = NotificationSettings(
      liveConnection = value["liveConnection"] ?: false,
      messages = value["messages"] ?: true,
      scheduledTasks = value["scheduledTasks"] ?: true,
      needsAttention = value["needsAttention"] ?: true,
    )
  }
}

internal class NotificationStorage(private val context: Context) {
  private val preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

  var settings: NotificationSettings
    get() = NotificationSettings(
      // 고른 적이 없으면 개인용 앱에서는 켜져 있다. 비서가 먼저 알려 주는 것이 기본이다.
      liveConnection = preferences.getBoolean(LIVE, PersonalMail.joined(context)),
      messages = preferences.getBoolean(MESSAGES, true),
      scheduledTasks = preferences.getBoolean(SCHEDULED, true),
      needsAttention = preferences.getBoolean(ATTENTION, true),
    )
    set(value) = commit {
      putBoolean(LIVE, value.liveConnection)
      putBoolean(MESSAGES, value.messages)
      putBoolean(SCHEDULED, value.scheduledTasks)
      putBoolean(ATTENTION, value.needsAttention)
    }

  /** 알림에 이름과 메시지를 보여도 되는지. 계정이 아니라 이 폰의 값이라 로그아웃해도 남는다. 읽지 못하면 가린다. */
  var showsContent: Boolean
    get() = runCatching { preferences.getBoolean(SHOWS_CONTENT, true) }.getOrDefault(false)
    set(value) = commit { putBoolean(SHOWS_CONTENT, value) }

  var endpoint: String
    get() = preferences.getString(ENDPOINT, "").orEmpty()
    set(value) = commit { putString(ENDPOINT, value) }

  var spaceId: String
    get() = preferences.getString(SPACE_ID, "").orEmpty()
    set(value) = commit { putString(SPACE_ID, value) }

  var locale: String
    get() = preferences.getString(LOCALE, "").orEmpty()
    set(value) = commit { putString(LOCALE, value) }

  var token: String
    get() = readSecret(TOKEN)
    set(value) = writeSecret(TOKEN, value)

  /** The server's custom request headers as a JSON object; they can hold an access proxy's secret. */
  var headers: String
    get() = readSecret(HEADERS)
    set(value) = writeSecret(HEADERS, value)

  /** 이 폰에만 두는 네이버 앱 비밀번호. 서버가 메일을 확인할 때만 보낸다. */
  var mailPassword: String
    get() = readSecret(MAIL_PASSWORD)
    set(value) = writeSecret(MAIL_PASSWORD, value)

  private fun readSecret(name: String): String {
    val encoded = preferences.getString(name, null) ?: return ""
    return runCatching {
      val bytes = Base64.decode(encoded, Base64.NO_WRAP)
      val cipher = Cipher.getInstance(TRANSFORMATION)
      cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, IV_SIZE))
      String(cipher.doFinal(bytes, IV_SIZE, bytes.size - IV_SIZE), Charsets.UTF_8)
    }.getOrElse {
      commit { remove(name) }
      ""
    }
  }

  private fun writeSecret(name: String, value: String) {
    if (value.isEmpty()) {
      commit { remove(name) }
      return
    }
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, key())
    val encrypted = cipher.iv + cipher.doFinal(value.toByteArray(Charsets.UTF_8))
    commit { putString(name, Base64.encodeToString(encrypted, Base64.NO_WRAP)) }
  }

  private fun key(): SecretKey {
    val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (keyStore.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
      init(
        KeyGenParameterSpec.Builder(
          KEY_ALIAS,
          KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        ).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .setKeySize(256)
          .build(),
      )
      generateKey()
    }
  }

  private fun commit(change: android.content.SharedPreferences.Editor.() -> Unit) {
    check(preferences.edit().apply(change).commit()) { "Could not save notification settings" }
  }

  private companion object {
    const val PREFERENCES = "com.rakazo.notifications"
    const val LIVE = "live_connection"
    const val MESSAGES = "messages"
    const val SCHEDULED = "scheduled_tasks"
    const val ATTENTION = "needs_attention"
    const val SHOWS_CONTENT = "shows_content"
    const val ENDPOINT = "endpoint"
    const val SPACE_ID = "space_id"
    const val LOCALE = "locale"
    const val TOKEN = "token"
    const val HEADERS = "server_headers"
    const val MAIL_PASSWORD = "mail_password"
    const val KEY_ALIAS = "rakazo.notifications.session"
    const val TRANSFORMATION = "AES/GCM/NoPadding"
    const val IV_SIZE = 12
  }
}
