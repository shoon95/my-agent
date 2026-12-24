package com.rakazo.homewidget

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.File
import java.io.IOException

internal const val DAY = 24 * 60 * 60 * 1000L

/** 위젯 파일. 로그인한 동안에만 있다. 폰 달력에서 읽은 일정은 담지 않는다. */
internal data class WidgetState(
  /** 일정의 제목과 시각을 보여도 되는지. 적혀 있지 않으면 가린다. */
  val titles: Boolean,
  val work: Work? = null,
)

/** 앱이 서버에서 읽어 둔 것. */
internal data class Work(
  val spaceId: String,
  /** 나를 기다리는 작업들의 번호. 번호를 모르면 `bot:<봇>`이다. */
  val waiting: Set<String>,
  /** 서버가 번호 없이 수만 알려 준 나머지. */
  val more: Int,
  /** 앱이 서버에 물은 시각. */
  val at: Long,
  /** 확인할 일과 말 걸기를 누르면 열 주소. 갈 곳이 없으면 null이다. */
  val open: String?,
  val talk: String?,
)

/** 하루가 지났거나 폰 시계가 뒤로 갔으면 지금도 맞는 수인지 알 수 없어 null이다. */
internal fun WidgetState.waitingCount(now: Long): Int? =
  work?.takeIf { now - it.at in 0 until DAY }?.let { it.waiting.size + it.more }

/** 앱과 알림 통로가 파일을 고치는 방법. */
internal class Edits {
  /** 앱이 서버에 묻는 사이 알림 통로가 본 것. 앱의 늦은 목록이 지우지 않게 `setWork`가 다시 더한다. */
  private var late: (WidgetState) -> WidgetState = { it }

  /** 앱은 이것을 부른 뒤에 서버에 묻는다. */
  fun show(state: WidgetState?, titles: Boolean): WidgetState {
    late = { it }
    return state?.copy(titles = titles) ?: WidgetState(titles)
  }

  /** 서버에 묻는 사이 위젯을 뗐으면 이미 지운 것을 다시 적지 않는다. */
  fun setWork(state: WidgetState?, work: Work, placed: Boolean) =
    state?.takeIf { placed }?.copy(work = work)?.let(late)

  fun addWaiting(state: WidgetState?, spaceId: String, runs: Map<String, String>): WidgetState? {
    late = { it.withWaiting(spaceId, runs) }
    return state?.let(late)
  }
}

/**
 * `bot:<봇>`은 봇의 본 대화에서 물은 것이라 그룹이나 곁가지의 작업과 따로 센다. 앱이 센 적 없는 공간의 것은 더하지 않는다.
 * 앱을 나갈 때 기다리는 것이 없었으면 누를 때 열 곳도 없었으므로, 새로 물은 대화를 연다.
 */
private fun WidgetState.withWaiting(spaceId: String, runs: Map<String, String>): WidgetState {
  val work = work?.takeIf { it.spaceId == spaceId } ?: return this
  val added = runs.filterValues { it !in work.waiting }
  val open = work.open ?: added.values.firstOrNull()?.let { chatLink(spaceId, it) }
  return copy(work = work.copy(waiting = work.waiting + added.keys, open = open))
}

/** `bot:<봇>`, `bot:<봇>:<곁가지>`, `group:<그룹>` 대화의 주소. 앱도 같은 주소를 만든다(home-widget.ts). */
private fun chatLink(spaceId: String, chat: String): String {
  val (kind, id, side) = chat.split(":") + ""
  return if (kind == "group") "group-thread?spaceId=$spaceId&groupId=$id"
  else "thread?spaceId=$spaceId&botId=$id&widget=1" + if (side.isEmpty()) "" else "&sideThreadId=$side"
}

internal fun parseWork(json: String): Work = workFrom(JSONObject(json))

private fun workFrom(json: JSONObject): Work {
  val waiting = json.getJSONArray("waiting")
  return Work(
    spaceId = json.getString("spaceId"),
    waiting = List(waiting.length(), waiting::getString).toSet(),
    more = json.getInt("more"),
    at = json.getLong("at"),
    open = json.link("open"),
    talk = json.link("talk"),
  )
}

private fun JSONObject.link(name: String): String? = if (isNull(name)) null else getString(name)

/** 파일이 없거나 깨졌으면 null이다. 위젯은 로그아웃한 것과 똑같이 아무것도 보이지 않는다. */
internal fun readState(file: File): WidgetState? = try {
  val json = JSONObject(file.readText())
  WidgetState(json.optBoolean("titles"), json.optJSONObject("work")?.let(::workFrom))
} catch (_: IOException) {
  null
} catch (_: JSONException) {
  null
}

/** 쓰지 못하면 지운다. 예전 파일이 남으면 가려야 할 제목이 계속 보인다. */
internal fun writeState(file: File, state: WidgetState) {
  val json = JSONObject().put("titles", state.titles)
  state.work?.let {
    json.put(
      "work",
      JSONObject()
        .put("spaceId", it.spaceId)
        .put("waiting", JSONArray(it.waiting))
        .put("more", it.more)
        .put("at", it.at)
        .put("open", it.open)
        .put("talk", it.talk),
    )
  }
  try {
    file.writeText(json.toString())
  } catch (_: IOException) {
    file.delete()
  }
}
