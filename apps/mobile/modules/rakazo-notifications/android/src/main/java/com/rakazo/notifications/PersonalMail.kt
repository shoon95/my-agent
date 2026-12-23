package com.rakazo.notifications

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject

// Event data never contains addresses, subjects, or a model response.
internal object MailWire {
  private val id = Regex("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
  fun event(line: String): String? {
    if (!line.startsWith("data: ")) return null
    val value = line.removePrefix("data: ")
    return value.takeIf { it == "clear" || id.matches(it) }
  }
  /** 서버가 메일을 확인하려고 비밀번호를 요청한 번호. */
  fun request(line: String): String? =
    line.takeIf { it.startsWith("data: key:") }?.removePrefix("data: key:")?.takeIf(id::matches)
  fun loan(request: String, password: String): String =
    JSONObject(mapOf("action" to "lendMail", "request" to request, "password" to password)).toString()
  /** 200은 전달됨, 400은 이미 끝난 요청이다. 그 밖에는 다시 연결해 같은 번호를 다시 받는다. */
  fun settled(status: Int) = status == 200 || status == 400
}
// 작업 폴링이 멈춰도 사용자가 켜 둔 메일 수신이 끝날 때까지 서비스는 유지한다.
// 대기하던 폴링을 취소해도 새 폴링과 공유하는 수신 작업은 취소하지 않는다.
internal suspend fun waitForMailWhenIdle(stream: Job?, standby: () -> Boolean) {
  if (stream?.isActive == true && standby()) stream.join()
}

internal class PersonalMail(private val context: Context) {
  private val manager = requireNotNull(context.getSystemService(NotificationManager::class.java))
  @Volatile private var job: Job? = null
  fun activeStream(): Job? = job?.takeIf { it.isActive }
  /** 비밀번호만 맡고 알림은 끈 상태와 구별한다. */
  fun alerting(): Boolean = owner?.let { prefs(context).getString(ALERTS, null) == it } == true
  @Volatile private var connection: HttpURLConnection? = null
  @Volatile private var owner: String? = null

  fun stop() {
    owner = null
    job?.cancel()
    job = null
    val old = connection
    connection = null
    if(old!=null) Thread { runCatching { old.disconnect() } }.start()
  }

  fun refresh(scope: CoroutineScope) {
    val account = NotificationStorage(context)
    if (!account.settings.liveConnection) { stop(); return }
    val endpoint = account.endpoint.trimEnd('/')
    val bound = listening(context,endpoint,account.token)
    if (bound != null && bound == owner && job?.isActive == true) return
    stop()
    if (bound == null) return
    owner = bound
    val token = account.token
    if (listening(context,endpoint,token)!=bound) return
    job = scope.launch {
      var retry=2000L
      while (isActive && owner==bound) {
        val liveAccount = NotificationStorage(context)
        if (!liveAccount.settings.liveConnection ||
          listening(context, liveAccount.endpoint.trimEnd('/'), liveAccount.token) != bound) break
        var stream:HttpURLConnection?=null
        try {
          val c=URL(endpoint+"/ext/moa/mail-events").openConnection() as HttpURLConnection
          stream=c
          connection=c
          c.instanceFollowRedirects=false
          c.connectTimeout=10000
          c.readTimeout=55000
          identify(c,token)
          c.setRequestProperty("Accept","text/event-stream")
          c.setRequestProperty("Accept-Encoding","identity")
          if(!isActive || owner!=bound)break
          val code=c.responseCode
          if(code==401 || code==403 || code==404)break
          if(code!=200 || c.contentType?.substringBefore(';')!="text/event-stream")throw java.io.IOException()
          c.inputStream.bufferedReader().use { lines ->
            while(isActive && owner==bound) {
              val line=lines.readLine()?:break
              if(deliverNotice(bound,line)){retry=2000L;continue}
              if(line.length>256)throw java.io.IOException()
              val request=MailWire.request(line)
              val id=request?:MailWire.event(line)?:continue
              retry=2000L
              if(!isActive || owner!=bound)break
              val live=NotificationStorage(context)
              if(!live.settings.liveConnection || listening(context,live.endpoint.trimEnd('/'),live.token)!=bound)break
              if(request!=null)lend(endpoint,token,bound,live.mailPassword,request) else deliver(bound,id)
            }
          }
        }catch(_: Exception){
          // Reconnect after sleep or a network change. No credentials or content in logs.
        }finally{
          if(connection===stream)connection=null
          stream?.disconnect()
        }
        delay(retry)
        retry=(retry*2).coerceAtMost(60000L)
      }
    }
  }

  private fun identify(c:HttpURLConnection,token:String) {
    c.setRequestProperty("Authorization","Bearer "+token)
    c.setRequestProperty("X-Moa-Mobile","1")
    c.setRequestProperty("X-Personal","1")
  }

  private fun lend(endpoint:String,token:String,bound:String,password:String,request:String) {
    if(prefs(context).getString(KEEPER,null)!=bound || password.isEmpty())return
    val c=URL(endpoint+"/ext/moa/today").openConnection() as HttpURLConnection
    try {
      c.requestMethod="POST"
      c.instanceFollowRedirects=false
      c.connectTimeout=10000
      c.readTimeout=10000
      c.doOutput=true
      identify(c,token)
      c.setRequestProperty("Content-Type","application/json")
      c.outputStream.use { it.write(MailWire.loan(request,password).toByteArray()) }
      if(!MailWire.settled(c.responseCode))throw java.io.IOException()
    } finally { c.disconnect() }
  }

  private fun deliver(bound:String,id:String) {
    synchronized(lock) {
      if(owner!=bound || prefs(context).getString(ALERTS,null)!=bound)return
      if(id=="clear"){manager.cancel(TAG,1);return}
      if(prefs(context).getString("seen",null)==id||!manager.areNotificationsEnabled())return
      if(Build.VERSION.SDK_INT>=26) {
        manager.createNotificationChannel(NotificationChannel(TAG,"중요 메일",NotificationManager.IMPORTANCE_HIGH))
        if(manager.getNotificationChannel(TAG)?.importance==NotificationManager.IMPORTANCE_NONE)return
      }
      val intent=Intent(Intent.ACTION_VIEW,Uri.parse("shoonagent://today")).setPackage(context.packageName)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      val open=PendingIntent.getActivity(context,9041,intent,PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
      @Suppress("DEPRECATION")
      val n=if(Build.VERSION.SDK_INT>=26)Notification.Builder(context,TAG) else Notification.Builder(context)
      manager.notify(TAG,1,n.setSmallIcon(R.drawable.ic_rakazo_notification)
        .setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(true)
        .setContentTitle("확인할 중요 메일이 있어요")
        .setContentText("오늘 화면에서 내용을 확인하세요.").setContentIntent(open).build())
      prefs(context).edit().putString("seen",id).commit()
    }
  }

  /** 종류가 붙은 알림이면 true. 중요 메일과 같은 계정에서 켜 둔 동안만 띄운다. */
  private fun deliverNotice(bound:String,line:String):Boolean {
    val signal=NoticeSignal.parse(line)?:return false
    synchronized(lock) {
      val live=NotificationStorage(context)
      if(owner==bound && live.settings.liveConnection && allowed(context,live.endpoint.trimEnd('/'),live.token)==bound)
        PersonalNotices.deliver(context,signal)
    }
    return true
  }
  companion object {
    private const val TAG="personal.mail"
    private const val ALERTS="active"
    private const val KEEPER="keeper"
    private val lock=Any()
    private fun prefs(c:Context)=c.getSharedPreferences(TAG,Context.MODE_PRIVATE)
    private fun scoped(c:Context,url:String,token:String,name:String):String? {
      if(!url.startsWith("https://") || !isAllowedNotificationEndpoint(url))return null
      val key=AlertScope.scope(url,token)
      return key.takeIf{it.isNotBlank() && prefs(c).getString(name,null)==it}
    }
    fun allowed(c:Context,url:String,token:String)=scoped(c,url,token,ALERTS)
    fun keeps(c:Context,url:String,token:String)=
      scoped(c,url,token,KEEPER)!=null && NotificationStorage(c).mailPassword.isNotEmpty()
    // 알림을 꺼도 비밀번호를 맡은 폰은 서버의 요청을 받아야 한다.
    private fun listening(c:Context,url:String,token:String)=
      scoped(c,url,token,ALERTS)?:scoped(c,url,token,KEEPER)
    private fun signedIn(c:Context,url:String,token:String):String {
      val store=NotificationStorage(c)
      require(url.trimEnd('/')==store.endpoint.trimEnd('/') && token.isNotBlank() && store.token==token)
      val key=AlertScope.scope(url,token)
      require(key.isNotBlank()&&isAllowedNotificationEndpoint(url))
      return key
    }
    fun bind(c:Context,url:String,token:String,enable:Boolean) {
      synchronized(lock) {
        val key=signedIn(c,url,token)
        if(enable){prefs(c).edit().putString(ALERTS,key).commit();return}
        prefs(c).edit().remove(ALERTS).remove("seen").commit()
        c.getSystemService(NotificationManager::class.java)?.cancel(TAG,1)
        // 끈 뒤에는 복구 신호도 오지 않는다.
        PersonalNotices.clear(c)
      }
    }
    /** 앱 비밀번호를 이 폰에 둔다. 빈 값이면 지운다. */
    fun keep(c:Context,url:String,token:String,password:String) {
      synchronized(lock) {
        if(password.isEmpty()){forget(c);return}
        val key=signedIn(c,url,token)
        NotificationStorage(c).mailPassword=password
        prefs(c).edit().putString(KEEPER,key).commit()
      }
    }
    private fun forget(c:Context) {
      prefs(c).edit().remove(KEEPER).commit()
      NotificationStorage(c).mailPassword=""
    }
    fun clear(c:Context){
      synchronized(lock) {
        forget(c)
        prefs(c).edit().clear().commit()
        c.getSystemService(NotificationManager::class.java)?.cancel(TAG,1)
        PersonalNotices.clear(c)
      }
    }
  }
}
