package com.rakazo.screencover

import android.app.Activity
import android.app.Application
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Choreographer
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver
import android.view.WindowManager
import android.view.inspector.WindowInspector
import androidx.fragment.app.DialogFragment
import androidx.lifecycle.Lifecycle
import com.facebook.react.ReactActivity
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.util.ReactFindViewUtil
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** 잠겨 있어도 보여 줄 창의 맨 바깥 View에 붙은 `nativeID`. JS의 `ABOVE_LOCK`과 같다. */
private const val ABOVE_LOCK = "above-app-lock"

/**
 * 앱 잠금이 켜져 있으면 앱을 떠날 때 화면을 비우고, 앱이 `uncover`를 부를 때까지 비워 둔다.
 * 그동안 앱이 띄우는 창은 언제 떴든 `ABOVE_LOCK` 표시가 있는 것만 보이고, 나머지는 `uncover` 뒤에 나타난다.
 */
class RakazoScreenCoverModule : Module() {
  companion object {
    /** 앱이 떠 있어도 사용자가 내용을 보지 못하는 동안 참이다. 도착한 알림을 버릴지도 이것으로 정한다. */
    @Volatile
    var covered = false
      private set
  }

  private val main = Handler(Looper.getMainLooper())
  private var activity: Activity? = null
  private var enabled = false
  private val hidden = mutableSetOf<View>()

  @Volatile private var leftAt: Long? = null

  override fun definition() = ModuleDefinition {
    Name("RakazoScreenCover")
    // Android 9까지는 대화 위에 따로 뜬 창을 찾아 가릴 방법이 없다.
    Constant("supported") { Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q }

    OnCreate {
      // 잠긴 채 앱을 닫았다 다시 열면 앞선 값이 남아 새 화면을 가리지 않는다.
      covered = false
      application()?.registerActivityLifecycleCallbacks(lifecycle)
    }
    OnDestroy {
      application()?.unregisterActivityLifecycleCallbacks(lifecycle)
      main.post {
        Choreographer.getInstance().removeFrameCallback(everyFrame)
        closeHiddenAlerts()
        hidden.filter { modalIn(it) != null }.forEach(::remove)
      }
    }

    AsyncFunction("setEnabled") { next: Boolean ->
      enabled = next
      leftAt = null
      current()?.let(::hideFromRecents)
      // 켜는 사이에 앱을 떠났으면 `onActivityStopped`는 이미 지나갔다.
      if (next && !onScreen()) {
        leftAt = now()
        cover()
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("cover") { cover() }.runOnQueue(Queues.MAIN)

    Function("uncover") {
      leftAt = null
      // 부르는 사이에 앱을 다시 떠났으면 가린 채로 두고, 그때 떠난 것으로 센다.
      main.post { if (enabled && !onScreen()) leftAt = now() else uncover() }
      Unit
    }

    Function("awayMs") { leftAt?.let { (now() - it).toDouble() } }
  }

  /** 사용자가 시계를 바꿔도 그대로이고, 폰이 잠든 시간도 센다. */
  private fun now() = SystemClock.elapsedRealtime()

  private fun application() = appContext.reactContext?.applicationContext as? Application

  private fun current() = activity ?: appContext.currentActivity

  /** 앱을 여는 사이에 떠나면 `onActivityStopped`를 받지 못하므로, 받은 것을 기억하지 않고 물어본다. */
  private fun onScreen() =
    (current() as? ReactActivity)?.lifecycle?.currentState?.isAtLeast(Lifecycle.State.STARTED) == true

  private val lifecycle = object : Application.ActivityLifecycleCallbacks {
    override fun onActivityStarted(started: Activity) {
      if (started !is ReactActivity) return
      activity = started
      hideFromRecents(started)
      if (covered) cover()
    }

    // 권한 창이나 지문 창이 위에 떠도 onPause는 온다. 화면에서 사라졌을 때만 떠난 것으로 본다.
    override fun onActivityStopped(left: Activity) {
      if (left !== current() || !enabled) return
      leftAt = leftAt ?: now()
      cover()
      // 돌아올 때 시스템이 `onActivityStarted`보다 먼저 창을 그리게 할 수 있다.
      hideWindows()
    }

    override fun onActivityDestroyed(destroyed: Activity) {
      if (destroyed === activity) activity = null
    }

    override fun onActivityCreated(created: Activity, state: Bundle?) = Unit
    override fun onActivityResumed(resumed: Activity) = Unit
    override fun onActivityPaused(paused: Activity) = Unit
    override fun onActivitySaveInstanceState(saved: Activity, state: Bundle) = Unit
  }

  private fun hideFromRecents(activity: Activity) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      activity.setRecentsScreenshotEnabled(!enabled)
    } else if (enabled) {
      // Android 12까지는 최근 앱 화면만 가리는 방법이 없어 화면 캡처도 함께 막힌다.
      activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    } else {
      activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
  }

  private fun cover() {
    covered = true
    activity = current()
    Choreographer.getInstance().removeFrameCallback(everyFrame)
    Choreographer.getInstance().postFrameCallback(everyFrame)
  }

  private fun uncover() {
    covered = false
    current()?.let { setContentVisible(it, true) }
    for (window in hidden) {
      if (modalIn(window)?.childCount == 0) remove(window)
      else window.visibility = View.VISIBLE
    }
    hidden.clear()
  }

  /**
   * React Native의 `Modal`이 띄운 창이면 그 내용을 담은 View.
   * React Native는 숨은 창을 이미 닫힌 것으로 여긴다(`Dialog.isShowing`). 가린 동안 사라진 `Modal`은
   * 내용만 빠지고 창이 남아, 다시 보이면 빈 막이 앱을 막는다. 그래서 여기서 치운다.
   */
  private fun modalIn(window: View): ViewGroup? {
    val modal = window.findViewById<ViewGroup>(android.R.id.content)?.getChildAt(0) as? ViewGroup
    return modal?.takeIf { window.isAttachedToWindow && it.context is ThemedReactContext }
  }

  private fun remove(window: View) {
    current()?.windowManager?.removeViewImmediate(window)
  }

  /** 가려 둔 동안 프레임마다 그리기 전에 확인한다. 앱을 떠나면 멈추고, 돌아올 때 `cover`가 다시 건다. */
  private val everyFrame = object : Choreographer.FrameCallback, ViewTreeObserver.OnPreDrawListener {
    override fun doFrame(frameTimeNanos: Long) {
      if (!covered || !onScreen()) return
      hideWindows()
      // 이 콜백 뒤에 뜨는 창도 이번 프레임에 그려진다. 그 창보다 먼저 그리기 차례가 오게 해 한 번 더 확인한다.
      activity?.window?.decorView?.let {
        it.viewTreeObserver.addOnPreDrawListener(this)
        it.requestLayout()
      }
      Choreographer.getInstance().postFrameCallback(this)
    }

    override fun onPreDraw(): Boolean {
      activity?.window?.decorView?.viewTreeObserver?.removeOnPreDrawListener(this)
      if (covered) hideWindows()
      return true
    }
  }

  private fun setContentVisible(activity: Activity, visible: Boolean) {
    activity.findViewById<View>(android.R.id.content)?.visibility =
      if (visible) View.VISIBLE else View.INVISIBLE
  }

  /** 대화와, 그 위에 따로 뜬 창과, 그 창에서 연 목록을 숨긴다. */
  private fun hideWindows() {
    val activity = activity ?: return
    setContentVisible(activity, false)
    val screen = activity.window.decorView
    val token = tokenOf(screen) ?: return
    val windows = WindowInspector.getGlobalWindowViews()
    val own = windows.filter { tokenOf(it) == token }.map { it.windowToken }
    for (window in windows) {
      if (window === screen || (tokenOf(window) != token && tokenOf(window) !in own)) continue
      if (ReactFindViewUtil.findView(window, ABOVE_LOCK) != null) {
        // 창이 먼저 뜨고 내용이 나중에 붙어 숨겨 둔 것
        if (hidden.remove(window)) window.visibility = View.VISIBLE
      } else if (window.visibility == View.VISIBLE) {
        window.visibility = View.INVISIBLE
        hidden += window
      }
    }
  }

  /** 앱을 다시 불러와도 확인 창(Alert)은 남아, 로그아웃한 뒤 로그인 화면 위에 나타날 수 있다. */
  private fun closeHiddenAlerts() {
    (activity as? ReactActivity)
      ?.supportFragmentManager
      ?.fragments
      ?.filterIsInstance<DialogFragment>()
      ?.filter { it.dialog?.window?.decorView in hidden }
      ?.forEach { it.dismissAllowingStateLoss() }
  }

  private fun tokenOf(window: View) = (window.layoutParams as? WindowManager.LayoutParams)?.token
}
