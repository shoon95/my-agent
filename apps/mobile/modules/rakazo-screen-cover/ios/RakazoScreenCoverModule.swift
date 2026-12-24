import ExpoModulesCore
import UIKit
import os

/// 앱 잠금이 켜져 있으면 앱을 떠날 때 화면을 가리고, 앱이 `uncover`를 부를 때까지 가려 둔다.
/// 안드로이드의 같은 이름 모듈과 뜻이 같다.
public class RakazoScreenCoverModule: Module {
  // 아래 둘은 메인 스레드에서만 쓴다.
  private var enabled = false
  /// `uncover`를 기다리는지. 거짓이면 앱이 다시 활성이 될 때 걷는다.
  private var held = false
  private var observer: NSObjectProtocol?
  /// 앱을 떠난 때. 사용자가 시계를 바꿔도 그대로이고, 폰이 잠든 시간도 센다.
  private let leftAt = OSAllocatedUnfairLock<ContinuousClock.Instant?>(initialState: nil)

  public func definition() -> ModuleDefinition {
    Name("RakazoScreenCover")

    View(RakazoScreenCoverView.self) {}

    Constant("supported") { true }

    OnCreate {
      // 앱 전환 화면이나 제어 센터가 뜨기 직전에 온다. queue를 주면 늦어져 내용이 잠깐 보인다.
      self.observer = NotificationCenter.default.addObserver(
        forName: UIApplication.willResignActiveNotification, object: nil, queue: nil
      ) { [weak self] _ in
        if self?.enabled == true { Cover.show() }
      }
    }
    OnDestroy {
      if let observer = self.observer { NotificationCenter.default.removeObserver(observer) }
    }

    // 권한 창이나 Face ID 창이 위에 떠도 활성은 풀린다. 화면에서 사라졌을 때만 떠난 것으로 본다.
    OnAppEntersBackground {
      guard self.enabled else { return }
      self.leave()
    }
    // 가릴 때 창이 없었거나 떠난 사이 새로 생겼을 수 있어 다시 덮는다.
    OnAppEntersForeground { if self.held { Cover.show() } }
    OnAppBecomesActive { if self.held { Cover.show() } else { Cover.hide() } }

    AsyncFunction("setEnabled") { (enabled: Bool) in
      self.enabled = enabled
      // 켜는 사이에 앱을 떠났으면 위의 알림은 이미 지나갔다.
      let state = UIApplication.shared.applicationState
      if enabled && state != .active { Cover.show() }
      if enabled && state == .background { self.leave() }
    }.runOnQueue(.main)

    AsyncFunction("cover") {
      self.held = true
      Cover.show()
    }.runOnQueue(.main)

    Function("uncover") {
      self.leftAt.withLock { $0 = nil }
      DispatchQueue.main.async {
        let state = UIApplication.shared.applicationState
        // 부르는 사이에 앱을 다시 떠났으면 가린 채로 두고, 그때 떠난 것으로 센다.
        if self.enabled && state == .background {
          self.leftAt.withLock { $0 = .now }
          return
        }
        self.held = false
        // 앱 전환 화면이 떠 있으면 앱으로 돌아올 때 걷는다.
        if !self.enabled || state == .active { Cover.hide() }
      }
    }

    Function("awayMs") { () -> Double? in
      self.leftAt.withLock { $0 }.map { $0.duration(to: .now) / .milliseconds(1) }
    }
  }

  private func leave() {
    leftAt.withLock { $0 = $0 ?? .now }
    held = true
    Cover.show()
  }
}

/// 앱의 시트, 경고, 키보드보다 위에 뜨는 창. 앱을 다시 불러와도 남아 가린 채로 이어진다.
private enum Cover {
  // 메인 스레드에서만 쓴다.
  nonisolated(unsafe) private static var window: UIWindow?
  /// 가린 동안 보여 줄 화면. 없으면 빈 화면이다.
  nonisolated(unsafe) private static weak var screen: UIView?

  static func show() {
    guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first,
      window?.windowScene !== scene
    else { return }
    let cover = UIWindow(windowScene: scene)
    cover.rootViewController = UIViewController()
    cover.rootViewController?.view.backgroundColor = .systemBackground
    // 앱에서 고른 밝은·어두운 화면은 창마다 걸려 있다.
    cover.overrideUserInterfaceStyle = scene.keyWindow?.overrideUserInterfaceStyle ?? .unspecified
    cover.windowLevel = UIWindow.Level(.greatestFiniteMagnitude)
    cover.accessibilityViewIsModal = true
    // 키 창으로 만들면 앱이 띄우는 시트와 경고가 이 창 위에 뜬다.
    cover.isHidden = false
    window = cover
    if let screen { put(screen) }
  }

  static func hide() {
    window?.isHidden = true
    window = nil
  }

  static func put(_ view: UIView) {
    screen = view
    guard let window, let root = window.rootViewController?.view else { return }
    // 쓰던 글의 키보드가 잠금 화면 위에 남지 않게 한다.
    window.windowScene?.windows.forEach { $0.endEditing(true) }
    view.frame = root.bounds
    view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    root.addSubview(view)
    UIAccessibility.post(notification: .screenChanged, argument: view)
  }

  static func remove(_ view: UIView) {
    view.removeFromSuperview()
    if screen === view { screen = nil }
  }
}

/// 자식을 `Cover`의 창으로 옮겨 그린다. 크기와 배치는 앱 안의 제자리를 따른다.
class RakazoScreenCoverView: ExpoView {
  private let screen = UIView()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    // 다른 창에는 React Native의 누르기 처리가 없다. 모달이 쓰는 것을 붙인다.
    let touches = (NSClassFromString("RCTSurfaceTouchHandler") as? NSObject.Type)?.init()
    _ = touches?.perform(NSSelectorFromString("attachToView:"), with: screen)
  }

  override func mountChildComponentView(_ childComponentView: UIView, index: Int) {
    screen.insertSubview(childComponentView, at: index)
  }

  override func unmountChildComponentView(_ childComponentView: UIView, index: Int) {
    childComponentView.removeFromSuperview()
  }

  override func didMoveToSuperview() {
    super.didMoveToSuperview()
    if superview == nil { Cover.remove(screen) } else { Cover.put(screen) }
  }
}
