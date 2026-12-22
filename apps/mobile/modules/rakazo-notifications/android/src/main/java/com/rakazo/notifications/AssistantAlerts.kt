package com.rakazo.notifications

import android.app.Notification
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Base64
import java.net.URI
import java.security.MessageDigest
import java.util.concurrent.Executors
import javax.net.ssl.HttpsURLConnection
import org.json.JSONObject

// Send only an allowlisted event category and time. No notification text, links,
// account identifiers, sender names, actions or codes leave the device.
internal object AlertFilter {
  private val excluded = Regex("인증|비밀|보안|결제|금융|뱅크|토스|카카오페이|주식|자산|대금|거래|매수|매도|매매|코드|송금|은행|잔액|이체|출금|입금|신용|카드|보험|증권|대출|페이|계좌|공동인증|일회용|bank|card|toss|finance|money|pay|wallet|stock|otp|password|passcode|verification|security|authenticate|one.time|token|로그인|[0-9]{4,8}",RegexOption.IGNORE_CASE)
  private val time = Regex("""(?<![\d:])(?:[01]?\d|2[0-3]):[0-5]\d(?![\d:])""")
  fun blocked(value:String) = excluded.containsMatchIn(value)
  fun event(app:String,message:String):String? {
    if (blocked(app) || blocked(message)) return null
    val what=when {
      Regex("배송|배달|택배|delivery|shipment",RegexOption.IGNORE_CASE).containsMatchIn(message)->"배송"
      Regex("마감|기한|deadline|due date",RegexOption.IGNORE_CASE).containsMatchIn(message)->"마감"
      Regex("회의|일정|초대|약속|미팅|meeting|calendar|invitation",RegexOption.IGNORE_CASE).containsMatchIn(message)->"일정"
      Regex("배포|빌드|deployment|build",RegexOption.IGNORE_CASE).containsMatchIn(message)->"개발 작업"
      else->return null
    }
    val state=when {
      Regex("취소|cancel", RegexOption.IGNORE_CASE).containsMatchIn(message)->"취소"
      Regex("지연|연기|delay|postpon", RegexOption.IGNORE_CASE).containsMatchIn(message)->"지연"
      Regex("변경|수정|변동|reschedul|changed", RegexOption.IGNORE_CASE).containsMatchIn(message)->"변경"
      Regex("실패|실패함|failed", RegexOption.IGNORE_CASE).containsMatchIn(message)->"실패"
      Regex("예정|다가오|시작|초대|upcoming|invited", RegexOption.IGNORE_CASE).containsMatchIn(message)->"예정"
      else->return null
    }
    val clock=time.find(message)?.value
    return listOfNotNull(what,state,if(message.contains("내일")) "내일" else null,clock).joinToString(" ")
  }
}

internal object AlertScope {
  private fun prefs(c:Context)=c.getSharedPreferences("personal.alerts",Context.MODE_PRIVATE)
  fun scope(endpoint:String,token:String):String {
    if(token.isBlank()||!endpoint.startsWith("https://"))return ""
    return Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest((endpoint.trimEnd('/')+"\u0000"+token).toByteArray()),Base64.NO_WRAP)
  }
  fun clear(c:Context){prefs(c).edit().clear().commit()}
  fun selected(c:Context,endpoint:String,token:String):Set<String>{
    val key=scope(endpoint,token)
    val state=prefs(c)
    if(key.isEmpty()||state.getString("owner","")!=key)return emptySet()
    return state.getStringSet("packages",emptySet())?.toSet().orEmpty()
  }
  fun options(c:Context):List<Map<String,String>>{
    val pm=c.packageManager
    return pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER),0)
      .distinctBy{it.activityInfo.packageName}.mapNotNull{
        val id=it.activityInfo.packageName
        val title=it.loadLabel(pm).toString().take(64)
        if(id==c.packageName || AlertFilter.blocked(id+" "+title))null else mapOf("id" to id,"label" to title)
      }.sortedBy{it["label"]}
  }
  fun set(c:Context,endpoint:String,token:String,packages:List<String>){
    if(packages.isEmpty()){clear(c);return}
    check(granted(c))
    val storage=NotificationStorage(c)
    val key=scope(endpoint,token)
    check(key.isNotBlank() && storage.token==token && storage.endpoint.trimEnd('/')==endpoint.trimEnd('/'))
    val ids=options(c).map{it["id"]}.toSet()
    require(packages.size<=16 && packages.all{it in ids})
    prefs(c).edit().putString("owner",key).putStringSet("packages",packages.toSet()).commit()
  }
  fun granted(c:Context):Boolean=Build.VERSION.SDK_INT>=27 &&
    c.getSystemService(NotificationManager::class.java).isNotificationListenerAccessGranted(ComponentName(c,AssistantAlerts::class.java))
}

class AssistantAlerts:NotificationListenerService(){
  private val executor=Executors.newSingleThreadExecutor()
  private val recent=mutableMapOf<String,Long>()
  override fun onDestroy(){executor.shutdownNow();super.onDestroy()}
  override fun onNotificationPosted(sbn:StatusBarNotification){
    val sender=sbn.packageName
    if(sbn.user!=android.os.Process.myUserHandle()||sbn.isOngoing ||sbn.notification.flags and Notification.FLAG_GROUP_SUMMARY != 0)return
    val filter=prefsForSender(sender)?:return
    val extras=sbn.notification.extras ?: return
    val message=listOf(Notification.EXTRA_TITLE,Notification.EXTRA_TEXT,Notification.EXTRA_BIG_TEXT).joinToString(" "){extras.getCharSequence(it)?.toString()?.take(500).orEmpty()}
    val event=AlertFilter.event(sender,message)?:return
    val now=System.currentTimeMillis()
    val label=runCatching{packageManager.getApplicationLabel(packageManager.getApplicationInfo(sender,0)).toString().take(70)}.getOrNull()?:return
    if(AlertFilter.blocked(label))return
    recent.entries.removeAll{now-it.value>900000}
    if(recent.containsKey(sender+event)||recent.size>=60)return
    recent[sender+event]=now
    val payload=JSONObject().put("action","device").put("kind","notification").put("label",label).put("text",event).toString().toByteArray()
    executor.execute {
      for(wait in listOf(0L,5000L,20000L)){
        if(wait>0)try{Thread.sleep(wait)}catch(_:InterruptedException){break}
        if(filter!=prefsForSender(sender))break
        val status=runCatching{send(filter,payload)}.getOrNull()
        if(status!=null && status<500)break
      }
    }
  }
  private fun prefsForSender(id:String):Pair<String,String>? =runCatching{
    val storage=NotificationStorage(this)
    val base=storage.endpoint
    val token=storage.token
    if(id in AlertScope.selected(this,base,token))base to token else null
  }.getOrNull()
  private fun send(session:Pair<String,String>,payload:ByteArray):Int{
    val url=URI(session.first)
    require(url.scheme=="https"&&url.userInfo==null)
    val conn=url.resolve("/ext/moa/today").toURL().openConnection() as HttpsURLConnection
    try{
      conn.instanceFollowRedirects=false
      conn.connectTimeout=8000
      conn.readTimeout=10000
      conn.requestMethod="POST"
      conn.doOutput=true
      conn.setRequestProperty("Authorization","Bearer "+session.second)
      conn.setRequestProperty("X-Moa-Mobile","1")
      conn.setRequestProperty("X-Personal","1")
      conn.setRequestProperty("Content-Type","application/json")
      conn.outputStream.use{it.write(payload)}
      return conn.responseCode
    }finally{conn.disconnect()}
  }
}
