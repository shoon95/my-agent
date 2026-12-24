package com.rakazo.notifications

import org.json.JSONObject

private const val DAY_MS = 86_400_000L
/** 묶음 푸시가 폰의 시계로 끝나기 전에 와도 이만큼까지는 이번 것으로 본다. */
private const val CLOCK_SKEW_MS = 600_000L

/** 방해 금지 시간이라 띄우지 않은 대화와 그 스페이스. [toldUntil]까지 생긴 밤의 일은 이미 묶어 알렸다. */
internal data class HeldNews(val chats: Map<String, String> = emptyMap(), val toldUntil: Long = 0) {
  fun json(): String = JSONObject().put("chats", JSONObject(chats)).put("toldUntil", toldUntil).toString()

  companion object {
    fun read(json: String?): HeldNews {
      val root = JSONObject(json ?: return HeldNews())
      val chats = root.getJSONObject("chats")
      return HeldNews(chats.keys().asSequence().associateWith(chats::getString), root.getLong("toldUntil"))
    }
  }
}

/** 이 폰의 시계, 저장소, 알림창, 서버. */
internal interface QuietPhone {
  val now: Long
  var held: HeldNews
  val settings: NotificationSettings
  /** 로그아웃할 때마다 바뀐다. */
  val session: Long
  /** 걸어 둔 [wake]의 시각. 도는 중인 것도 센다. */
  val pendingEnd: Long?
  /** [end]가 지나면 폰이 [QuietNews.tell]을 부르게 한다. */
  fun wake(end: Long)
  fun runs(spaceId: String, filter: String): RunPage
  /** 이 작업의 이 상태를 알리는 알림이 이미 떠 있는지. */
  fun shows(run: RunRecord): Boolean
  fun showSummary(unread: List<RunRecord>)
  fun clearSummary()
}

/** 폰이 서버에 직접 물어 띄우는 알림의 방해 금지 시간. 서버 푸시는 서버가 미룬다. */
internal class QuietNews(private val phone: QuietPhone) {
  /**
   * 띄우지 말아야 하면 true. 폰이 끊겼다가 끝난 뒤에야 본 밤의 일도 서버는 묶음에 넣었으므로, 지금뿐
   * 아니라 일이 생긴 때도 본다.
   */
  fun hold(run: RunRecord, hours: QuietHours?): Boolean = synchronized(sessionLock) {
    val at = run.at ?: phone.now
    if (quietHoursEnd(hours, phone.now) == null && quietHoursEnd(hours, at) == null) return false
    val held = phone.held
    // 답을 기다리는 작업은 앱을 켤 때마다 새로 나온 것처럼 오고, 시작 직전의 일은 푸시로 떠 있을 수 있다.
    if (at <= held.toldUntil || phone.shows(run)) return true
    phone.held = held.copy(chats = held.chats + (run.threadId to run.spaceId))
    follow(hours)
    true
  }

  /** 미룬 것이 있으면 [hours]가 끝날 때 알리게 한다. 그사이 시간을 바꾸면 알릴 때도 옮긴다. */
  fun follow(hours: QuietHours?) {
    if (phone.held.chats.isEmpty()) return
    val pending = phone.pendingEnd
    val end = quietHoursEnd(hours, phone.now)
    // 이미 끝났으면 곧 돌 작업을 그대로 둔다. 다시 걸 때마다 뒤로 밀린다.
    if (end == null && pending != null && pending <= phone.now) return
    if (end == null || end != pending) phone.wake(end ?: phone.now)
  }

  /** 서버가 묶음 푸시를 보냈다. 이 폰이 먼저 띄운 묶음은 거둔다. */
  fun pushed() = synchronized(sessionLock) {
    // 끝나려면 멀었으면 앞선 방해 금지의 푸시가 늦게 온 것이다. 새로 미룬 것은 둔다.
    val end = phone.pendingEnd ?: 0
    if (end - phone.now < CLOCK_SKEW_MS) phone.held = HeldNews(toldUntil = phone.now)
    phone.clearSummary()
  }

  /** 아직 읽지 않은 것을 한 번 묶어 알린다. 서버에 묻지 못하면 IOException을 던진다. */
  fun tell() {
    val session = phone.session
    val asked = phone.held.chats
    val askedAt = phone.now
    val pages = asked.values.distinct().flatMap { space -> listOf("active", "recent").map { page(space, it) } }
    synchronized(sessionLock) {
      if (session != phone.session) return
      // 다른 기기에서 끝을 늦췄거나 묻는 사이 다시 시작했으면 끝날 때 다시 온다.
      pages.firstNotNullOfOrNull { quietHoursEnd(it.quietHours, phone.now) }?.let { return phone.wake(it) }
      val held = phone.held
      // 묻는 사이 푸시가 왔다.
      if (asked.keys.none { it in held.chats }) return
      // 미룬 대화의 마지막 일은 이 폰이 알리지 않는 종류일 수 있다. 미룰 때 이미 가렸다.
      val news = pages.flatMap { page ->
        page.runs.filter {
          it.threadId in held.chats ||
            missed(it, page.quietHours, held.toldUntil, askedAt) && alerts(it, phone.settings)
        }
      }
      val left = held.chats - asked.keys - news.map { it.threadId }.toSet()
      phone.held = HeldNews(left, askedAt)
      // 묻는 사이에 새로 미룬 대화다.
      if (left.isNotEmpty()) phone.wake(askedAt)
      // 끝난 뒤에 온 답이 벌써 떠 있는 대화는 또 알리지 않는다. 읽고 미뤄 둔 질문은 그 대화에 새 글이 와도 세지 않는다.
      val unread = news.filter { it.unread && !(it.read && it.waitingMessageId != null) }
        .filter { it.notificationsEnabled && !phone.shows(it) }
        .sortedWith(compareByDescending(::needsUser).thenByDescending { it.at })
        .distinctBy { it.threadId }
      if (unread.isNotEmpty()) phone.showSummary(unread)
    }
  }

  /** 지난 하루 안에 끝난 방해 금지 시간에 생겼는데, 폰이 끊겨 미뤄 두지 못했다. */
  private fun missed(run: RunRecord, hours: QuietHours?, toldUntil: Long, now: Long): Boolean {
    val at = run.at ?: return false
    val end = quietHoursEnd(hours, at) ?: return false
    return at > toldUntil && end > now - DAY_MS
  }

  /** 로그인이 끝났거나 나간 스페이스에는 알릴 것이 없다. */
  private fun page(spaceId: String, filter: String): RunPage = try {
    phone.runs(spaceId, filter)
  } catch (error: ApiException) {
    if (error.status !in setOf(401, 403, 404)) throw error
    RunPage(emptyList(), sideChats = false)
  }
}
