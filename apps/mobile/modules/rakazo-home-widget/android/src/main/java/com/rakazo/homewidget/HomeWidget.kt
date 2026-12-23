package com.rakazo.homewidget

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import java.io.File

/** 앱과 알림 통로가 위젯 파일을 고치는 곳. 고치면 위젯을 바로 다시 그린다. */
object HomeWidget {
  private val edits = Edits()

  /** 위젯이 홈 화면에 놓여 있는지. */
  fun placed(context: Context): Boolean = ids(context).isNotEmpty()

  /** 앱이 꺼진 동안 새로 나를 기다리는 작업(작업 번호 → 물은 대화, `bot:<봇>`이나 `group:<그룹>`)을 더한다. */
  fun addWaiting(context: Context, spaceId: String, runs: Map<String, String>) =
    update(context) { addWaiting(it, spaceId, runs) }

  /** 로그아웃한 것과 같아진다. 깨진 파일도 지운다. */
  @Synchronized
  fun clear(context: Context) {
    file(context).delete()
    redraw(context)
  }

  @Synchronized
  internal fun update(context: Context, change: Edits.(WidgetState?) -> WidgetState?) {
    val before = state(context)
    val after = edits.change(before)
    if (after == null || after == before) return
    writeState(file(context), after)
    redraw(context)
  }

  @Synchronized
  internal fun state(context: Context) = readState(file(context))

  /** 백업에 들어가지 않는 자리다. */
  private fun file(context: Context) = File(context.noBackupFilesDir, "home-widget.json")

  internal fun redraw(context: Context) {
    val ids = ids(context)
    if (ids.isEmpty()) return
    context.sendBroadcast(
      Intent(AppWidgetManager.ACTION_APPWIDGET_UPDATE)
        .setComponent(ComponentName(context, HomeWidgetProvider::class.java))
        .putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids),
    )
  }

  internal fun ids(context: Context): IntArray =
    AppWidgetManager.getInstance(context)
      .getAppWidgetIds(ComponentName(context, HomeWidgetProvider::class.java))
}
