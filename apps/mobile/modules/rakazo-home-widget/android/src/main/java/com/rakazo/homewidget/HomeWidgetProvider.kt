package com.rakazo.homewidget

import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import kotlin.concurrent.thread

class HomeWidgetProvider : AppWidgetProvider() {
  /** 놓기, 떼기, 크기 바꾸기, 알람, 시각·언어 바뀜 가운데 무엇이 와도 처음부터 다시 그린다. */
  override fun onReceive(context: Context, intent: Intent) {
    val pending = goAsync()
    thread {
      draw(context)
      pending.finish()
    }
  }
}
