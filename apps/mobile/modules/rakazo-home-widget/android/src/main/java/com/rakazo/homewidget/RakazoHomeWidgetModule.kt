package com.rakazo.homewidget

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** 부른 차례대로 한 줄로 돈다. 로그아웃의 `clear` 뒤에 앞서 부른 쓰기가 끼어들지 않는다. */
class RakazoHomeWidgetModule : Module() {
  private val context get() = requireNotNull(appContext.reactContext)

  override fun definition() = ModuleDefinition {
    Name("RakazoHomeWidget")

    AsyncFunction("placed") { HomeWidget.placed(context) }

    AsyncFunction("show") { titles: Boolean ->
      HomeWidget.update(context) { show(it, titles) }
      // 폰 설정에서 달력을 허락하거나 거둬도 안드로이드가 알리지 않아, 바뀐 것이 없어도 다시 그린다.
      HomeWidget.redraw(context)
    }

    // `clear`한 뒤에는 `show`할 때까지 쓰지 않는다.
    AsyncFunction("setWork") { work: String ->
      val next = parseWork(work)
      HomeWidget.update(context) { setWork(it, next, HomeWidget.placed(context)) }
    }

    AsyncFunction("clear") { HomeWidget.clear(context) }
  }
}
