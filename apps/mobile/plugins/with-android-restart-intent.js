// 시스템이 앱을 끝낸 뒤 알림·링크·공유를 누르면 안드로이드는 앱을 처음 켠 예전 intent로 onCreate를 부르고,
// 누른 것은 화면이 뜨기 전에 onNewIntent로 준다. Expo(ReactActivityDelegateWrapper)는 이때 온 것을 버려
// 대화 목록이나 예전에 누른 대화가 열린다. 버려질 intent를 시작 intent로 바꿔 꺼진 앱을 연 것과 같게 한다.
// 예전 intent가 공유면 이미 보냈어도 공유 화면이 또 뜬다. 그래서 되살릴 때는 아직 기다리는 공유로만 연다.
const { CodeGenerator, withMainActivity } = require("expo/config-plugins");

const RESTART_INTENT = `
  private var restartIntent: android.content.Intent? = null

  /** 한 번 연 알림을 앱이 JS만 다시 시작하거나(로그아웃, 업데이트) 화면을 다시 만들 때(글자 크기) 또 열지 않는다. */
  private val forgetRestartIntent: () -> Unit = {
    restartIntent?.setAction(android.content.Intent.ACTION_MAIN)?.setData(null)?.replaceExtras(null as android.os.Bundle?)
  }

  override fun onNewIntent(intent: android.content.Intent) {
    // Expo가 준비되기 전에는 reactDelegate가 없고, 이때 온 intent는 아래 super에서 버려진다.
    if (reactDelegate == null) {
      if (restartIntent == null) reactActivityDelegate.reactHost?.addBeforeDestroyListener(forgetRestartIntent)
      restartIntent = intent
      setIntent(intent)
      // 공유는 expo-sharing이 시작 intent를 읽어 공유 화면 주소로 바꾼다.
      expo.modules.sharing.SharingReactActivityLifecycleListener(this).onCreate(this, null)
      // FCM이 직접 그린 알림은 주소 없이 extras만 담아 온다.
      expo.modules.notifications.service.delegates.ExpoNotificationLifecycleListener().onCreate(this, null)
    }
    super.onNewIntent(intent)
  }

  override fun onDestroy() {
    // 화면을 다시 만들 때 안드로이드가 같은 intent를 새 화면에 넘긴다.
    forgetRestartIntent()
    reactActivityDelegate.reactHost?.removeBeforeDestroyListener(forgetRestartIntent)
    super.onDestroy()
  }

  /** 앱은 공유를 보냈거나 입력칸에 옮겼거나 닫으면 expo-sharing에서 비운다. 남아 있으면 아직 기다리는 공유다. */
  override fun onSaveInstanceState(outState: android.os.Bundle) {
    super.onSaveInstanceState(outState)
    outState.putParcelable("waitingShare", expo.modules.sharing.SharingSingleton.intent)
  }

  /** 사람이 새로 공유하면 저장된 상태도, 최근 앱에서 열었다는 표시도 없다. */
  private fun reopenWaitingShare(saved: android.os.Bundle?) {
    val fromRecents = intent.flags and android.content.Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
    if (saved == null && !fromRecents) return
    @Suppress("DEPRECATION")
    val waiting = saved?.getParcelable<android.content.Intent>("waitingShare")
    if (waiting != null) setIntent(waiting)
    else if (intent.action?.startsWith(android.content.Intent.ACTION_SEND) == true)
      setIntent(android.content.Intent(android.content.Intent.ACTION_MAIN))
  }
`;

function addRestartIntent(src) {
  const reopened = CodeGenerator.mergeContents({
    tag: "reopen-waiting-share",
    src,
    newSrc: "    reopenWaitingShare(savedInstanceState)",
    anchor: /super\.onCreate\(/,
    offset: 0,
    comment: "    //",
  }).contents;
  return CodeGenerator.mergeContents({
    tag: "restart-intent",
    src: reopened,
    newSrc: RESTART_INTENT,
    anchor: /class MainActivity\b/,
    offset: 1,
    comment: "  //",
  }).contents;
}

function withAndroidRestartIntent(config) {
  return withMainActivity(config, (cfg) => {
    cfg.modResults.contents = addRestartIntent(cfg.modResults.contents);
    return cfg;
  });
}

module.exports = withAndroidRestartIntent;
module.exports.addRestartIntent = addRestartIntent;
