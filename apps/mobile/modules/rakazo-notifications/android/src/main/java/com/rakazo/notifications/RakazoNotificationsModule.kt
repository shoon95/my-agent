// My Agent v19에서 수정한 Rakazo 파일입니다. 변경 내역은 저장소의 MIGRATION.md에 있습니다.
package com.rakazo.notifications

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.Settings
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class RakazoNotificationsModule : Module() {
  private var contact:Promise?=null
  private var incomingReceiver: android.content.BroadcastReceiver? = null
  override fun definition() = ModuleDefinition {
    Name("RakazoNotifications")
    Constants("supportsSenderAvatars" to true)
    Events("onIncomingCallChanged")
    AsyncFunction("assistantApps") { base:String, token:String ->
      val c=context()
      mapOf("apps" to AlertScope.options(c),"selected" to AlertScope.selected(c,base,token).toList(),"granted" to AlertScope.granted(c))
    }
    AsyncFunction("assistantSelect") {base:String,token:String,packages:List<String> ->
      AlertScope.set(context(),base,token,packages)
    }
    AsyncFunction("assistantAccess") {
      context().startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
    AsyncFunction("assistantContact") { promise:Promise ->
      val activity=appContext.currentActivity
      if (activity==null || contact!=null)promise.resolve(null) else {
        contact=promise
        try {
          activity.startActivityForResult(Intent(Intent.ACTION_PICK,android.provider.ContactsContract.CommonDataKinds.Phone.CONTENT_URI),17209)
        }catch(_:Exception){ contact=null;promise.resolve(null) }
      }
    }
    OnActivityResult { _, result ->
      if(result.requestCode==17209){
        val waiting=contact
        contact=null
        val uri=result.data?.data
        val value=runCatching{
          if(result.resultCode!=android.app.Activity.RESULT_OK||uri==null||uri.scheme!="content"||uri.authority!=android.provider.ContactsContract.AUTHORITY)null
          else context().contentResolver.query(uri,arrayOf("display_name","data1"),null,null,null)?.use{
            if(it.moveToFirst())listOfNotNull(it.getString(0),it.getString(1)).joinToString(" ") else null
          }
        }.getOrNull()
        waiting?.resolve(value)
      }
    }
    OnStartObserving {
      val receiver = object : android.content.BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) { sendEvent("onIncomingCallChanged", emptyMap<String, String>()) }
      }
      incomingReceiver = receiver
      val filter = android.content.IntentFilter(IncomingCalls.CHANGED)
      if (Build.VERSION.SDK_INT >= 33) context().registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
      else context().registerReceiver(receiver, filter)
    }
    OnStopObserving {
      incomingReceiver?.let { context().unregisterReceiver(it) }
      incomingReceiver = null
    }

    AsyncFunction("configureIncomingSession") { endpoint: String, headers: Map<String, String> ->
      if (!isAllowedNotificationEndpoint(endpoint)) throw IllegalArgumentException("Invalid notification endpoint")
      val storage = NotificationStorage(context())
      storage.endpoint = endpoint
      storage.token = headers["authorization"]?.removePrefix("Bearer ") ?: ""
      storage.headers = org.json.JSONObject(headers.filterKeys { it.lowercase() != "authorization" && it.lowercase() != "x-rakazo-space-id" }).toString()
    }
    AsyncFunction("reportIncomingCall") { call: Map<String, String> ->
      IncomingCalls.report(context(), org.json.JSONObject(call), fromApp = true)
    }
    AsyncFunction("endIncomingCall") { id: String -> IncomingCalls.end(context(), id) }
    AsyncFunction("finishAnswer") { id: String, success: Boolean -> IncomingCalls.end(context(), id) }
    AsyncFunction("clearIncomingCalls") { IncomingCalls.clear(context()) }
    AsyncFunction("incomingState") { mapOf("token" to "", "actions" to IncomingCalls.take(context()), "ringing" to IncomingCalls.ringing(context())) }

    Function("hasPendingAnswer") { IncomingCalls.hasPendingAnswer(context()) }

    AsyncFunction("mailAlertsEnabled") { endpoint:String,token:String ->
      val c=context()
      PersonalMail.alerts(c,endpoint,token) && NotificationStorage(c).settings.liveConnection
    }
    AsyncFunction("enableMailAlerts") { endpoint:String,token:String,enable:Boolean ->
      val c=context()
      PersonalMail.bind(c,endpoint,token,enable)
      if(NotificationStorage(c).settings.liveConnection) RakazoNotificationService.start(c)
    }
    AsyncFunction("joinAssistant") { endpoint:String,token:String -> PersonalMail.join(context(),endpoint,token) }
    AsyncFunction("mailPasswordKept") { endpoint:String,token:String -> PersonalMail.keeps(context(),endpoint,token) }
    AsyncFunction("keepMailPassword") { endpoint:String,token:String,password:String ->
      val c=context()
      PersonalMail.keep(c,endpoint,token,password)
      if(NotificationStorage(c).settings.liveConnection) RakazoNotificationService.start(c)
    }
    AsyncFunction("getSettings") {
      NotificationStorage(context()).settings.toMap()
    }

    AsyncFunction("setSettings") { value: Map<String, Boolean>, endpoint: String, token: String, spaceId: String, locale: String, headers: String ->
      val context = context()
      val storage = NotificationStorage(context)
      if (endpoint.isNotBlank() && !isAllowedNotificationEndpoint(endpoint)) {
        throw IllegalArgumentException("Public servers need https://. HTTP only works on your local network.")
      }
      storage.endpoint = endpoint
      storage.token = token
      storage.headers = headers
      storage.spaceId = spaceId
      storage.locale = locale
      storage.settings = NotificationSettings.fromMap(value)
      if (storage.settings.liveConnection && endpoint.isNotBlank() && token.isNotBlank()) {
        RakazoNotificationService.start(context)
      } else {
        RakazoNotificationService.stop(context)
        // 끈 뒤에는 복구 신호도 오지 않는다.
        PersonalNotices.clear(context)
      }
    }

    Function("showsContent") { NotificationStorage(context()).showsContent }

    AsyncFunction("setShowsContent") { shown: Boolean -> NotificationContent.setShown(context(), shown) }

    AsyncFunction("resume") { endpoint: String, token: String, spaceId: String, locale: String, headers: String ->
      resume(endpoint, token, spaceId, locale, headers)
    }

    AsyncFunction("resumeAfterMute") { endpoint: String, token: String, spaceId: String, locale: String, headers: String, botId: String ->
      resume(endpoint, token, spaceId, locale, headers, mutedBotId = botId)
    }

    AsyncFunction("stop") { clearSession: Boolean ->
      val context = context()
      if (clearSession) {
        AlertScope.clear(context)
        PersonalMail.clear(context)
        // 토큰을 먼저 지운다. 그 뒤에 온 푸시는 로그인이 없어 버려지고, 앞서 온 푸시는 아래에서 거둔다.
        val storage = NotificationStorage(context)
        storage.token = ""
        storage.headers = ""
        storage.spaceId = ""
        RakazoNotificationService.clearSession(context)
      } else {
        RakazoNotificationService.stop(context)
      }
    }

    AsyncFunction("setOpenThread") { botId: String?, threadId: String? ->
      RakazoNotificationService.setOpenThread(context(), botId, threadId)
    }

    AsyncFunction("startCall") { title: String, promise: Promise ->
      RakazoCallService.start(context(), title) { started -> promise.resolve(started) }
    }

    AsyncFunction("stopCall") {
      RakazoCallService.stop(context())
    }

    AsyncFunction("openSettings") {
      val context = context()
      context.startActivity(
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
          .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
      )
    }

    AsyncFunction("canPostPromotedNotifications") {
      if (Build.VERSION.SDK_INT < 36) {
        true
      } else {
        val manager = context().getSystemService(NotificationManager::class.java)
        runCatching {
          manager.javaClass.getMethod("canPostPromotedNotifications").invoke(manager) as Boolean
        }.getOrDefault(false)
      }
    }

    Function("hasPromotedSettings") {
      Build.VERSION.SDK_INT >= 36 && runCatching {
        val context = context()
        promotedSettingsIntent(context).resolveActivity(context.packageManager) != null
      }.getOrDefault(false)
    }

    AsyncFunction("openPromotedSettings") {
      val context = context()
      val promoted = promotedSettingsIntent(context)
      runCatching { context.startActivity(promoted) }.getOrElse {
        context.startActivity(
          Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
      }
    }
  }

  private fun resume(
    endpoint: String,
    token: String,
    spaceId: String,
    locale: String,
    headers: String,
    mutedBotId: String? = null,
  ) {
    val context = context()
    if (endpoint.isNotBlank() && !isAllowedNotificationEndpoint(endpoint)) {
      RakazoNotificationService.stop(context)
    } else {
      val storage = NotificationStorage(context)
      storage.endpoint = endpoint
      storage.token = token
      storage.headers = headers
      storage.spaceId = spaceId
      storage.locale = locale
      if (storage.settings.liveConnection && endpoint.isNotBlank() && token.isNotBlank()) {
        RakazoNotificationService.start(context, mutedBotId = mutedBotId)
      }
    }
  }

  private fun promotedSettingsIntent(context: Context) =
    Intent("android.settings.APP_NOTIFICATION_PROMOTION_SETTINGS")
      .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

  private fun context() = appContext.reactContext
    ?: throw IllegalStateException("Android application context is unavailable")
}
