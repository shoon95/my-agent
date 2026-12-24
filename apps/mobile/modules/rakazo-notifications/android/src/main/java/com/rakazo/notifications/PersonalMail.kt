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
  /** 로그아웃했거나 이 통로가 없는 서버다. 배터리를 쓰며 다시 잇지 않고, 앱을 다시 열 때 한 번 시도한다. */
  fun refused(status: Int) = status == 401 || status == 403 || status == 404
}
/** 서버 신호를 듣는 까닭과 그동안 알림창에 남는 표시. 여럿이면 앞의 것으로 표시한다. */
internal enum class ListenReason(val key: String, val standby: String) {
  ALERTS("active", "중요 메일 알림 켜짐"),
  /** 알림을 꺼도 비밀번호를 맡은 폰은 서버의 요청을 받아야 한다. */
  KEEPER("keeper", "메일 확인 연결됨"),
  /** 개인용 앱에 로그인했다. 연결 끊김은 따로 켜지 않아도 알린다. */
  MEMBER("member", "비서와 연결됨");

  companion object {
    /** 까닭마다 저장한 계정이 지금 계정과 같아야 한다. 로그인만 한 폰은 알림을 띄울 수 없으면 듣지 않는다. */
    fun of(account: String, notifies: Boolean, saved: (String) -> String?): ListenReason? =
      entries.find { account.isNotBlank() && saved(it.key) == account && (it != MEMBER || notifies) }
  }
}

internal class PersonalMail(private val context: Context) {
  private val manager = requireNotNull(context.getSystemService(NotificationManager::class.java))
  @Volatile private var job: Job? = null
  fun activeStream(): Job? = job?.takeIf { it.isActive }
  val runNews = RunNews()
  @Volatile private var opened = ListenReason.MEMBER
  fun standbyTitle() = opened.standby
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
    val bound = accountKey(endpoint,account.token)
    val why = reason(context,endpoint,account.token)
    // 까닭이 바뀌면 다시 이어 지금 있는 신호를 새로 받는다.
    if (why != null && bound == owner && why == opened && job?.isActive == true) return
    stop()
    if (why == null) return
    owner = bound
    opened = why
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
          // 지금 로그인으로 보낼 비밀번호가 없으면 서버가 놓친 메일 확인을 이 폰에 맡기지 않는다.
          if(!keeps(context,endpoint,token))c.setRequestProperty("X-Moa-Mail-Key","0")
          c.setRequestProperty("Accept-Encoding","identity")
          if(!isActive || owner!=bound)break
          val code=c.responseCode
          if(MailWire.refused(code))break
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
    if(prefs(context).getString(ListenReason.KEEPER.key,null)!=bound || password.isEmpty())return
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
      if(owner!=bound || prefs(context).getString(ListenReason.ALERTS.key,null)!=bound)return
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
        .setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(true).setGroup(TAG)
        .setContentTitle("확인할 중요 메일이 있어요")
        .setContentText("오늘 화면에서 내용을 확인하세요.").setContentIntent(open).build())
      prefs(context).edit().putString("seen",id).commit()
    }
  }

  /** 종류가 붙은 신호면 true. 중요 메일 알림을 켜지 않아도 듣는 동안 띄우거나, 봇의 일을 확인하게 한다. */
  private fun deliverNotice(bound:String,line:String):Boolean {
    val runs=RunNews.id(line)
    val signal=NoticeSignal.parse(line)
    if(runs==null && signal==null)return false
    synchronized(lock) {
      val live=NotificationStorage(context)
      if(owner==bound && live.settings.liveConnection && listening(context,live.endpoint.trimEnd('/'),live.token)==bound) {
        if(signal!=null)PersonalNotices.deliver(context,signal)
        // 비밀번호를 맡은 폰은 알림이 막혀도 듣는다. 띄울 수 없으면 확인하지 않는다.
        if(runs!=null && manager.areNotificationsEnabled())runNews.hear(runs)
      }
    }
    return true
  }
  companion object {
    internal const val TAG="personal.mail"
    private val lock=Any()
    private fun prefs(c:Context)=c.getSharedPreferences(TAG,Context.MODE_PRIVATE)
    /** 허용된 https 주소에 로그인한 계정. 아니면 빈 값이다. */
    private fun accountKey(url:String,token:String)=
      if(isAllowedNotificationEndpoint(url))AlertScope.scope(url,token) else ""
    private fun saved(c:Context,url:String,token:String,why:ListenReason)=
      accountKey(url,token).let{it.isNotBlank() && prefs(c).getString(why.key,null)==it}
    fun alerts(c:Context,url:String,token:String)=saved(c,url,token,ListenReason.ALERTS)
    fun keeps(c:Context,url:String,token:String)=
      saved(c,url,token,ListenReason.KEEPER) && NotificationStorage(c).mailPassword.isNotEmpty()
    private fun reason(c:Context,url:String,token:String):ListenReason? {
      val notifies=c.getSystemService(NotificationManager::class.java)?.areNotificationsEnabled()==true
      return ListenReason.of(accountKey(url,token),notifies){prefs(c).getString(it,null)}
    }
    private fun listening(c:Context,url:String,token:String)=
      reason(c,url,token)?.let{accountKey(url,token)}
    /** 개인용 앱에 로그인한 계정을 기억한다. 로그아웃하면 clear가 지운다. */
    fun join(c:Context,url:String,token:String) {
      synchronized(lock) { prefs(c).edit().putString(ListenReason.MEMBER.key,accountKey(url,token)).commit() }
    }
    fun joined(c:Context)=!prefs(c).getString(ListenReason.MEMBER.key,null).isNullOrEmpty()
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
        if(enable){prefs(c).edit().putString(ListenReason.ALERTS.key,key).commit();return}
        prefs(c).edit().remove(ListenReason.ALERTS.key).remove("seen").commit()
        c.getSystemService(NotificationManager::class.java)?.cancel(TAG,1)
      }
    }
    /** 앱 비밀번호를 이 폰에 둔다. 빈 값이면 지운다. */
    fun keep(c:Context,url:String,token:String,password:String) {
      synchronized(lock) {
        if(password.isEmpty()){forget(c);return}
        val key=signedIn(c,url,token)
        NotificationStorage(c).mailPassword=password
        prefs(c).edit().putString(ListenReason.KEEPER.key,key).commit()
      }
    }
    private fun forget(c:Context) {
      prefs(c).edit().remove(ListenReason.KEEPER.key).commit()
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
