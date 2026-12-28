const DEFAULT_INPUT_LENGTH = 100;

const isHighSurrogate = (code) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code) => code >= 0xdc00 && code <= 0xdfff;

/**
 * Return the remote key changes represented by a mobile input event. The remote receives one key
 * per code point, so Backspaces are counted in code points (one emoji is one Backspace) and the
 * changed text never starts with half of a surrogate pair.
 */
export function mobileInputChanges(oldValue, newValue, selectionStart = newValue.length) {
  // Space-bar caret gestures can leave unchanged text after the edit. It is local context,
  // not text to delete and retype on the remote computer.
  let suffix = 0;
  const caret = selectionStart ?? newValue.length;
  while (
    newValue.length - suffix > caret &&
    suffix < oldValue.length &&
    oldValue.charCodeAt(oldValue.length - suffix - 1) ===
      newValue.charCodeAt(newValue.length - suffix - 1)
  ) {
    suffix += 1;
  }
  if (suffix > 0 && isLowSurrogate(newValue.charCodeAt(newValue.length - suffix))) suffix -= 1;
  const newLength = newValue.length - suffix;
  const oldLength = oldValue.length - suffix;
  const limit = Math.min(oldLength, newLength);
  let prefix = 0;
  while (prefix < limit && oldValue.charCodeAt(prefix) === newValue.charCodeAt(prefix)) {
    prefix += 1;
  }
  // A change that starts between the halves of a pair keeps the whole pair in the change.
  if (
    prefix > 0 &&
    isHighSurrogate(oldValue.charCodeAt(prefix - 1)) &&
    (isLowSurrogate(oldValue.charCodeAt(prefix)) || isLowSurrogate(newValue.charCodeAt(prefix)))
  ) {
    prefix -= 1;
  }

  return {
    backspaces: Array.from(oldValue.slice(prefix, oldLength)).length,
    text: newValue.slice(prefix, newLength),
  };
}

/** True for browsers that can present a touch keyboard. */
export function isTouchBrowser(navigatorLike = globalThis.navigator, windowLike = globalThis) {
  return Boolean(navigatorLike?.maxTouchPoints > 0 || "ontouchstart" in windowLike);
}

/**
 * True for the I-beam the computer shows over text. It is a tall, narrow shape held by its middle:
 * an arrow or a hand is held by its tip, and a cross or a wait shape is as wide as it is tall.
 * `image` is noVNC's cursor: RGBA pixels with the hot spot.
 */
export function isTextCursor(image) {
  const { rgbaPixels, w, h, hotx, hoty } = image ?? {};
  if (!rgbaPixels?.length || !(w > 0) || !(h > 0)) return false;
  let left = w;
  let right = -1;
  let top = h;
  let bottom = -1;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (rgbaPixels[(y * w + x) * 4 + 3] < 128) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  const width = right - left + 1;
  const height = bottom - top + 1;
  if (width <= 0 || height < 8 || width > height * 0.7) return false;
  const middle = (value, start, size) => Math.abs(value - start - (size - 1) / 2) <= size / 4 + 1;
  return middle(hotx, left, width) && middle(hoty, top, height);
}

// The buttons zoom through these; two fingers zoom to anything in between.
const ZOOM_STEPS = [1, 1.5, 2, 3, 4];
// Text on the computer is readable on a phone from about this scale up.
const READABLE_SCALE = 0.6;
// After a tap, how long to wait for the computer's new pointer shape. An unchanged shape is not
// sent again, so it counts once the shorter time is up.
const CURSOR_SETTLE_MS = 300;
const CURSOR_WAIT_MS = 1000;
// A second tap this soon and this near is a double click, not a tap on the next thing.
const DOUBLE_TAP_MS = 500;
const DOUBLE_TAP_DISTANCE = 30;
// A finger held still this long right-clicks, or drags what it holds when it then moves.
const HOLD_MS = 500;
// A finger that moves less than this is still tapping.
const TAP_SLOP = 8;
// noVNC sends one wheel step for this much delta, and a browser on the computer scrolls about
// this many of its own pixels for one.
const WHEEL_DELTA = 50;
const WHEEL_PIXELS = 120;

/**
 * Local zoom of the desktop view: a CSS transform on the surface that noVNC does not know
 * about, so callers convert pointer coordinates with toCanvas() before handing them to noVNC.
 */
function createViewZoom(surface) {
  let zoom = 1;
  // The zoom the surface is drawn at, until apply() draws the next one.
  let appliedZoom = 1;
  let panX = 0;
  let panY = 0;
  // The surface's untransformed box, in client coordinates.
  const box = () => {
    const rect = surface.getBoundingClientRect();
    return {
      left: rect.left - panX,
      top: rect.top - panY,
      width: surface.clientWidth,
      height: surface.clientHeight,
    };
  };
  // Where the pan may put the desktop along one side: filling the surface once it is large enough
  // to, and in its middle, as noVNC leaves it, until then.
  const clampPan = (pan, size, start, length) => {
    if (length * zoom <= size) return size / 2 - (start + length / 2) * zoom;
    return Math.min(-start * zoom, Math.max(size - (start + length) * zoom, pan));
  };
  const apply = () => {
    const { width, height } = box();
    // The desktop's untransformed box within the surface, which can have empty bands around it.
    const outer = surface.getBoundingClientRect();
    const inner = surface.querySelector("canvas")?.getBoundingClientRect() ?? outer;
    const drawn = appliedZoom;
    panX = clampPan(panX, width, (inner.left - outer.left) / drawn, inner.width / drawn);
    panY = clampPan(panY, height, (inner.top - outer.top) / drawn, inner.height / drawn);
    appliedZoom = zoom;
    surface.style.transformOrigin = "0 0";
    surface.style.transform = zoom === 1 ? "" : `translate(${panX}px, ${panY}px) scale(${zoom})`;
  };
  // Zoom to `next`, moving what is under one client point to another.
  const zoomTo = (next, from, to) => {
    const { left, top } = box();
    const contentX = (from.x - left - panX) / zoom;
    const contentY = (from.y - top - panY) / zoom;
    zoom = Math.max(1, Math.min(ZOOM_STEPS.at(-1), next));
    panX = to.x - left - contentX * zoom;
    panY = to.y - top - contentY * zoom;
    apply();
    return { x: left + panX + contentX * zoom, y: top + panY + contentY * zoom };
  };
  const middle = () => {
    const { left, top, width, height } = box();
    return { x: left + width / 2, y: top + height / 2 };
  };
  return {
    get zoom() {
      return zoom;
    },
    middle,
    zoomTo,
    // Zoom with a client point in the middle; returns the point moved with the content.
    center: (point, next) => zoomTo(next, point, middle()),
    // Move the view with a finger; returns the part of the move that found no more desktop.
    pan(x, y) {
      const before = { x: panX, y: panY };
      panX += x;
      panY += y;
      apply();
      return { x: x - (panX - before.x), y: y - (panY - before.y) };
    },
    // noVNC maps a client point with the canvas's on-screen box but its own unzoomed scale.
    toCanvas(x, y, bounds) {
      return { x: bounds.left + (x - bounds.left) / zoom, y: bounds.top + (y - bounds.top) / zoom };
    },
    reset() {
      zoom = 1;
      appliedZoom = 1;
      panX = 0;
      panY = 0;
      surface.style.transform = "";
    },
  };
}

/**
 * Let fingers work the desktop the way they work a page on the phone: a tap clicks what it touches,
 * a drag scrolls, two fingers zoom, and a held finger right-clicks or drags what it holds. A drag
 * on a zoomed view moves the view first and scrolls the page from its edge on. A two-finger tap
 * right-clicks too.
 *
 * Touches are consumed at the touch level (not pointer capture) so iOS never turns them into
 * compatibility mouse events that noVNC would handle as direct touches. `viewControls` holds the
 * same actions as buttons (data-view="zoom-in|zoom-out|scroll-up|scroll-down"), for people who
 * cannot make the gestures.
 *
 * After a tap, `onTextField(isText)` hears whether it landed on text the person can type into,
 * judged by the computer's own pointer shape there. On text, the view zooms in on that spot until
 * it is readable, and back out on the next tap elsewhere. `onThreeFingerTap()` hears a tap with
 * three fingers, the way to the keyboard and its extra keys where there is no text to tap.
 */
export function attachTouchScreen(
  rfb,
  { surface, viewControls, documentTarget = globalThis.document, onTextField, onThreeFingerTap },
) {
  if (!surface || !documentTarget || rfb.viewOnly) return () => {};

  // What the fingers are doing: "tap" until they move or hold, then "scroll", "hold", "drag" or
  // "pinch"; "done" waits for the last finger to lift.
  let gesture = null;
  let touchId = null;
  let start = null;
  let last = null;
  let holdTimer = null;
  let pinch = null;
  // Where each finger landed, and whether three of them have only tapped so far.
  const landed = new Map();
  let threeFingerTap = false;
  let wheelX = 0;
  let wheelY = 0;
  let lastTap = null;
  let cursorWatch = null;
  // While the view is zoomed in on a tapped text field: the zoom to go back to, and where the
  // field is on the desktop, as fractions of it.
  let field = null;
  const view = createViewZoom(surface);

  const canvas = () => surface.querySelector("canvas");
  // While a button is down, noVNC covers the page with a capture overlay and only releases it
  // when a mouseup reaches that overlay (the canvas handler stops propagation). A synthetic
  // mouseup must therefore go to the overlay, which forwards it to the canvas and releases.
  const captureOverlay = () => {
    const overlay = documentTarget.getElementById?.("noVNC_mouse_capture_elem");
    return overlay && overlay.style?.display !== "none" ? overlay : null;
  };
  const canvasPoint = ({ x, y }) => {
    const bounds = canvas()?.getBoundingClientRect();
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return null;
    return view.toCanvas(
      Math.max(bounds.left, Math.min(bounds.right - 1, x)),
      Math.max(bounds.top, Math.min(bounds.bottom - 1, y)),
      bounds,
    );
  };
  const onDesktop = ({ x, y }) => {
    const bounds = canvas()?.getBoundingClientRect();
    return (
      Boolean(bounds) &&
      x >= bounds.left &&
      x < bounds.right &&
      y >= bounds.top &&
      y < bounds.bottom
    );
  };
  const mouse = (type, at, button = 0) => {
    const target = (type === "mouseup" && captureOverlay()) || canvas();
    const point = canvasPoint(at);
    if (!target || !point) return;
    target.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: point.x,
        clientY: point.y,
        button,
        buttons: type === "mousedown" ? (button === 2 ? 2 : 1) : 0,
      }),
    );
  };
  const click = (at, button) => {
    mouse("mousemove", at);
    mouse("mousedown", at, button);
    mouse("mouseup", at, button);
  };
  const wheel = (at, deltaX, deltaY) => {
    const point = canvasPoint(at);
    if (!point) return;
    canvas().dispatchEvent(
      new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        clientX: point.x,
        clientY: point.y,
        deltaX,
        deltaY,
        deltaMode: 0,
      }),
    );
  };
  // How large the desktop is shown before the zoom.
  const scale = () => {
    const target = canvas();
    // Before its first layout the canvas is zero wide, which would make every move endless steps.
    return target?.width > 0 && target.clientWidth > 0 ? target.clientWidth / target.width : 1;
  };
  // Scroll what was under the finger when it landed about as far as the finger moves.
  const scroll = (x, y) => {
    const pixels = WHEEL_PIXELS * scale() * view.zoom;
    wheelX -= x / pixels;
    wheelY -= y / pixels;
    for (; Math.abs(wheelX) >= 1; wheelX -= Math.sign(wheelX)) {
      wheel(start, Math.sign(wheelX) * WHEEL_DELTA, 0);
    }
    for (; Math.abs(wheelY) >= 1; wheelY -= Math.sign(wheelY)) {
      wheel(start, 0, Math.sign(wheelY) * WHEEL_DELTA);
    }
  };

  const stopCursorWatch = () => {
    clearInterval(cursorWatch);
    cursorWatch = null;
  };
  // A spot on the desktop as fractions of it, which a zoom or a move leaves in place.
  const spotOf = ({ x, y }) => {
    const bounds = canvas()?.getBoundingClientRect();
    if (!bounds || bounds.width <= 0 || bounds.height <= 0) return null;
    return { x: (x - bounds.left) / bounds.width, y: (y - bounds.top) / bounds.height };
  };
  const pointAt = (spot) => {
    const bounds = canvas()?.getBoundingClientRect();
    if (!spot || !bounds || bounds.width <= 0 || bounds.height <= 0) return null;
    return { x: bounds.left + spot.x * bounds.width, y: bounds.top + spot.y * bounds.height };
  };
  const centerField = (zoom) => {
    const point = pointAt(field.spot);
    if (point) view.center(point, zoom);
  };
  const reportField = (isText, spot) => {
    stopCursorWatch();
    if (isText && spot) {
      const zoomBefore = field?.zoomBefore ?? view.zoom;
      const readable =
        ZOOM_STEPS.find((step) => step * scale() >= READABLE_SCALE) ?? ZOOM_STEPS.at(-1);
      field = { zoomBefore, spot };
      if (readable > view.zoom) centerField(readable);
    } else if (!isText && field) {
      centerField(field.zoomBefore);
      field = null;
    }
    onTextField?.(isText);
  };
  // The computer answers a moved pointer with its shape there, a network round trip later.
  const watchCursor = (before, spot) => {
    stopCursorWatch();
    const startedAt = Date.now();
    cursorWatch = setInterval(() => {
      const image = rfb._cursorImage;
      const isText = isTextCursor(image);
      const changed = image !== before;
      const waited = Date.now() - startedAt;
      if (changed && isText) reportField(true, spot);
      else if (waited >= CURSOR_SETTLE_MS && (changed || isText)) reportField(isText, spot);
      else if (waited >= CURSOR_WAIT_MS) reportField(false, spot);
    }, 30);
  };
  const tap = (at) => {
    if (!onDesktop(at)) return;
    const now = Date.now();
    const near = (point) =>
      point !== null && Math.hypot(at.x - point.x, at.y - point.y) < DOUBLE_TAP_DISTANCE;
    // The first tap may have zoomed in on a text field meanwhile. The second then lands where the
    // finger already was or where the field went; both mean what the first one clicked.
    const again =
      lastTap !== null &&
      now - lastTap.time < DOUBLE_TAP_MS &&
      (near(lastTap.at) || near(pointAt(lastTap.spot)));
    const spot = again ? lastTap.spot : spotOf(at);
    lastTap = { at, spot, time: now };
    const before = rfb._cursorImage;
    click(pointAt(spot) ?? at, 0);
    watchCursor(before, spot);
  };

  const consume = (event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const pointOf = (touch) => ({ x: touch.clientX, y: touch.clientY });
  const changedTouch = (event) =>
    Array.from(event.changedTouches ?? []).find((touch) => touch.identifier === touchId);
  const surfaceTouches = (event) =>
    typeof surface.contains === "function"
      ? Array.from(event.touches ?? []).filter((touch) => surface.contains(touch.target))
      : Array.from(event.targetTouches ?? event.touches ?? []);
  const pinchOf = ([a, b]) => ({
    x: (a.clientX + b.clientX) / 2,
    y: (a.clientY + b.clientY) / 2,
    distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
  });
  const strayed = (event) =>
    Array.from(event.changedTouches ?? []).some((touch) => {
      const from = landed.get(touch.identifier);
      return from && Math.hypot(touch.clientX - from.x, touch.clientY - from.y) > TAP_SLOP;
    });
  const endGesture = (next) => {
    clearTimeout(holdTimer);
    if (gesture === "drag") mouse("mouseup", last);
    gesture = next;
  };
  const onTouchStart = (event) => {
    consume(event);
    stopCursorWatch();
    const touches = surfaceTouches(event);
    if (touches.length < 2) landed.clear();
    for (const touch of event.changedTouches ?? []) landed.set(touch.identifier, pointOf(touch));
    // Fingers that land together can arrive in one event, without the steps between.
    threeFingerTap =
      touches.length === 3 &&
      (gesture === null || gesture === "tap" || (gesture === "pinch" && pinch.canTap));
    if (touches.length === 2 && (gesture === null || gesture === "tap" || gesture === "scroll")) {
      const canTap = gesture !== "scroll";
      endGesture("pinch");
      pinch = { ...pinchOf(touches), canTap };
      start = pinch;
      return;
    }
    if (touches.length >= 2) {
      endGesture("done");
      return;
    }
    const touch = event.changedTouches?.[0];
    if (!touch) return;
    // A touch whose end was lost never blocks the next one.
    endGesture("tap");
    touchId = touch.identifier;
    start = pointOf(touch);
    last = start;
    wheelX = 0;
    wheelY = 0;
    holdTimer = setTimeout(() => {
      if (gesture === "tap") gesture = "hold";
    }, HOLD_MS);
  };
  const onTouchMove = (event) => {
    consume(event);
    if (gesture === "pinch") {
      const touches = surfaceTouches(event);
      if (touches.length !== 2) {
        // The finger left over from a two-finger tap moved, which takes the tap back.
        if (strayed(event)) pinch.canTap = false;
        return;
      }
      const next = pinchOf(touches);
      if (
        pinch.canTap &&
        Math.hypot(next.x - start.x, next.y - start.y) <= TAP_SLOP &&
        Math.abs(next.distance - start.distance) <= TAP_SLOP
      )
        return;
      field = null;
      lastTap = null;
      view.zoomTo((view.zoom * next.distance) / Math.max(1, pinch.distance), pinch, next);
      pinch = { ...next, canTap: false };
      return;
    }
    if (gesture === "done" && strayed(event)) threeFingerTap = false;
    const touch = changedTouch(event);
    if (!touch || gesture === null || gesture === "done") return;
    const at = pointOf(touch);
    if (gesture === "tap" || gesture === "hold") {
      if (Math.hypot(at.x - start.x, at.y - start.y) <= TAP_SLOP) return;
      clearTimeout(holdTimer);
      // The person moved the view or the page, so the next tap means what is there now.
      lastTap = null;
      if (gesture === "hold") {
        mouse("mousemove", start);
        mouse("mousedown", start);
        gesture = "drag";
      } else {
        mouse("mousemove", start);
        gesture = "scroll";
      }
    }
    if (gesture === "drag") {
      mouse("mousemove", at);
    } else {
      const rest = view.pan(at.x - last.x, at.y - last.y);
      scroll(rest.x, rest.y);
    }
    last = at;
  };
  const finishTouch = (event, completed) => {
    consume(event);
    if (gesture === "pinch" || gesture === "done") {
      if (!completed) {
        threeFingerTap = false;
        if (pinch) pinch.canTap = false;
      }
      if (surfaceTouches(event).length > 0) return;
      const rightClick = gesture === "pinch" && pinch.canTap && onDesktop(start);
      endGesture(null);
      if (rightClick) click(start, 2);
      else if (threeFingerTap) onThreeFingerTap?.();
      threeFingerTap = false;
      return;
    }
    if (!changedTouch(event)) return;
    const finished = gesture;
    endGesture(null);
    if (!completed) return;
    if (finished === "tap") tap(start);
    else if (finished === "hold" && onDesktop(start)) click(start, 2);
  };
  const onTouchEnd = (event) => finishTouch(event, true);
  const onTouchCancel = (event) => finishTouch(event, false);

  const onViewClick = (event) => {
    const action = event.target?.closest?.("[data-view]")?.dataset.view;
    const middle = view.middle();
    if (action === "scroll-up" || action === "scroll-down") {
      for (let step = 0; step < 3; step += 1) {
        wheel(middle, 0, action === "scroll-up" ? -WHEEL_DELTA : WHEEL_DELTA);
      }
    } else if (action === "zoom-in" || action === "zoom-out") {
      field = null;
      lastTap = null;
      const next =
        action === "zoom-in"
          ? ZOOM_STEPS.find((step) => step > view.zoom)
          : ZOOM_STEPS.findLast((step) => step < view.zoom);
      if (next) view.center(middle, next);
    }
  };
  // noVNC does not know about the zoom, so a real mouse gets the whole desktop back. Browsers also
  // send still moves of their own (Chromium does after a page lays out), which mean nothing.
  const onMouseMove = (event) => {
    if (!event.isTrusted || view.zoom === 1 || !(event.movementX || event.movementY)) return;
    field = null;
    view.reset();
  };
  const onResize = () => {
    // The phone's keyboard just took part of the screen: keep the field it types into in view.
    if (field) centerField(view.zoom);
    else view.pan(0, 0);
  };
  const resizeObserver =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onResize);
  const observeCanvas = () => {
    const target = canvas();
    if (target) resizeObserver?.observe(target);
  };
  resizeObserver?.observe(surface);
  observeCanvas();
  // noVNC fits the desktop into its on-screen box, which the zoom has already enlarged; a resize
  // while zoomed in, such as the phone's keyboard opening, would enlarge the desktop once more.
  rfb._screenSize = () => ({ w: surface.clientWidth, h: surface.clientHeight });
  const listen = { capture: true, passive: false };

  if (viewControls) viewControls.hidden = false;
  viewControls?.addEventListener("click", onViewClick);
  surface.classList.add("touch-screen");
  surface.addEventListener("mousemove", onMouseMove, true);
  surface.addEventListener("touchstart", onTouchStart, listen);
  surface.addEventListener("touchmove", onTouchMove, listen);
  surface.addEventListener("touchend", onTouchEnd, listen);
  surface.addEventListener("touchcancel", onTouchCancel, listen);
  // The canvas only exists once noVNC connects.
  rfb.addEventListener?.("connect", observeCanvas);

  return () => {
    endGesture(null);
    stopCursorWatch();
    delete rfb._screenSize;
    resizeObserver?.disconnect();
    viewControls?.removeEventListener("click", onViewClick);
    surface.removeEventListener("mousemove", onMouseMove, true);
    surface.removeEventListener("touchstart", onTouchStart, listen);
    surface.removeEventListener("touchmove", onTouchMove, listen);
    surface.removeEventListener("touchend", onTouchEnd, listen);
    surface.removeEventListener("touchcancel", onTouchCancel, listen);
    rfb.removeEventListener?.("connect", observeCanvas);
    surface.classList.remove("touch-screen");
    view.reset();
    if (viewControls) viewControls.hidden = true;
  };
}

const CONTROL_KEYSYM = 0xffe3;
const CONTROL_CODE = "ControlLeft";
const MOBILE_KEYS = {
  Escape: [0xff1b, "Escape"],
  Tab: [0xff09, "Tab"],
  Return: [0xff0d, "Enter"],
  ArrowLeft: [0xff51, "ArrowLeft"],
  ArrowUp: [0xff52, "ArrowUp"],
  ArrowRight: [0xff53, "ArrowRight"],
  ArrowDown: [0xff54, "ArrowDown"],
};

// Shift, Control, Alt, Meta, Super and Hyper: a latched Ctrl waits for the next other key.
const isModifierKeysym = (keysym) => keysym >= 0xffe1 && keysym <= 0xffee;

function keyNameFromEvent(event) {
  const target = event?.target?.closest?.("[data-key]") || event?.target;
  const name = target?.getAttribute?.("data-key");
  return typeof name === "string" ? name : "";
}

/**
 * Connect a text field to noVNC so touch keyboards can type into the remote
 * desktop, and expose Esc, Tab, Ctrl, and arrows.
 * The native app sets `window.__rakazoNativeKeys` and calls `rakazoComputerKeyboard.run`.
 * `rakazoComputerKeyboard.field(isText)` opens the keyboard for a tap on text and closes one it
 * opened after a tap elsewhere, and `toggle()` opens or closes it for its own sake; the native app, which has its own keyboard, is told instead.
 */
export function attachMobileKeyboard(
  rfb,
  {
    button,
    input,
    keyBar,
    Keyboard,
    backspaceKeysym,
    lookupKeysym,
    pasteText,
    documentTarget = globalThis.document,
    windowTarget = documentTarget?.defaultView ?? globalThis,
  },
) {
  if (!button || !input || !Keyboard || !documentTarget || rfb.viewOnly) return () => {};

  let lastValue = "";
  // What the remote computer has been sent; lastValue can differ while an IME composes at a moved caret.
  let sentValue = "";
  let closeOnButtonClick = false;
  let openedByTap = false;
  let controlLatched = false;
  let keyboardTouchAt = 0;
  let keyTouchAt = 0;
  const pageChrome = !windowTarget?.__rakazoNativeKeys;
  const visualViewport = windowTarget?.visualViewport;
  const viewportRoot = documentTarget.documentElement;
  const updateVisibleViewport = () => {
    if (documentTarget.activeElement !== input || !visualViewport) return;
    viewportRoot.style.setProperty("--mobile-visual-height", `${visualViewport.height}px`);
    viewportRoot.style.setProperty("--mobile-visual-top", `${visualViewport.offsetTop}px`);
  };
  const clearVisibleViewport = () => {
    viewportRoot.style.removeProperty("--mobile-visual-height");
    viewportRoot.style.removeProperty("--mobile-visual-top");
  };
  const resetInput = () => {
    input.value = "_".repeat(DEFAULT_INPUT_LENGTH - 1);
    lastValue = input.value;
    sentValue = lastValue;
  };
  const setOpen = (open) => {
    const label = open ? "Hide keyboard" : "Show keyboard";
    button.setAttribute("aria-pressed", String(open));
    button.setAttribute("aria-label", label);
    button.setAttribute("title", label);
    button.classList.toggle("active", open);
    viewportRoot.classList.toggle("mobile-keyboard-open", open);
    // The capture field is invisible; screen readers only meet it while it takes typing.
    if (open) {
      input.removeAttribute("aria-hidden");
      updateVisibleViewport();
    } else {
      input.setAttribute("aria-hidden", "true");
      clearVisibleViewport();
    }
    rfb.focusOnClick = !open;
  };
  const namedKey = (name) => {
    if (name === "Backspace") return [backspaceKeysym, "Backspace"];
    return MOBILE_KEYS[name] ?? null;
  };
  const controlButton = () => keyBar?.querySelector?.('[data-key="Control"]');
  const setControlLatched = (next) => {
    controlLatched = next;
    const control = controlButton();
    control?.setAttribute?.("aria-pressed", String(next));
    control?.classList?.toggle?.("active", next);
  };
  const sendTap = (keysym, code, explicitControl) => {
    if (keysym == null) return;
    const latched = controlLatched;
    const control = Boolean(explicitControl) || latched;
    if (control) rfb.sendKey(CONTROL_KEYSYM, CONTROL_CODE, true);
    if (control) {
      rfb.sendKey(keysym, code, true);
      rfb.sendKey(keysym, code, false);
    } else {
      rfb.sendKey(keysym, code);
    }
    if (control) rfb.sendKey(CONTROL_KEYSYM, CONTROL_CODE, false);
    if (latched) setControlLatched(false);
  };
  // Keys that noVNC turns into keysyms on keydown. A latched Ctrl is held from the press until the
  // key is released, as on a physical keyboard, so noVNC's keyup releases both.
  const heldControlKeys = new Set();
  // A keyup that never arrives must not leave Ctrl pressed on the remote past the keyboard.
  const releaseHeldControl = () => {
    if (heldControlKeys.size === 0) return;
    heldControlKeys.clear();
    rfb.sendKey(CONTROL_KEYSYM, CONTROL_CODE, false);
  };
  const sendKeyEvent = (keysym, code, down) => {
    if (!down) {
      rfb.sendKey(keysym, code, false);
      if (heldControlKeys.delete(keysym) && heldControlKeys.size === 0) {
        rfb.sendKey(CONTROL_KEYSYM, CONTROL_CODE, false);
      }
      return;
    }
    if (controlLatched && !isModifierKeysym(keysym)) {
      setControlLatched(false);
      if (heldControlKeys.size === 0) rfb.sendKey(CONTROL_KEYSYM, CONTROL_CODE, true);
      heldControlKeys.add(keysym);
    }
    rfb.sendKey(keysym, code, true);
  };
  const insertText = (text, explicitControl) => {
    if (typeof text !== "string" || !text) return;
    for (const character of text) {
      if (character === "\n" || character === "\r") {
        const key = namedKey("Return");
        sendTap(key[0], key[1], explicitControl);
        continue;
      }
      sendTap(lookupKeysym(character.codePointAt(0)), undefined, explicitControl);
    }
  };
  const repeatBackspace = (count) => {
    const times = Number(count);
    if (!Number.isInteger(times) || times < 1) return;
    const capped = Math.min(times, 500);
    for (let index = 0; index < capped; index += 1) sendTap(backspaceKeysym, "Backspace");
  };
  const run = (command) => {
    if (!command || typeof command !== "object") return;
    if (command.type === "text" || command.type === "char") {
      insertText(command.text, command.control === true);
      return;
    }
    if (command.type === "backspace") {
      repeatBackspace(command.count);
      return;
    }
    if (command.type !== "key") return;
    const key = namedKey(command.name);
    if (!key) return;
    sendTap(key[0], key[1], command.control === true);
  };
  // The whole text goes in at once, so its line breaks never press Enter in what takes it.
  const paste = (text) => {
    if (typeof text === "string" && text) pasteText?.(text);
  };
  let composing = false;
  const restoreCaret = () => {
    if (composing || documentTarget.activeElement !== input) return;
    const length = input.value.length;
    if (input.selectionStart !== length || input.selectionEnd !== length) {
      input.setSelectionRange?.(length, length);
    }
  };
  const onCompositionStart = () => {
    composing = true;
  };
  const onCompositionEnd = () => {
    composing = false;
    // A final input still on its way normalizes the field itself.
    if (input.value !== lastValue) return;
    if (input.value !== sentValue) input.value = sentValue;
    lastValue = sentValue;
    restoreCaret();
  };
  const show = () => {
    try {
      input.focus({ preventScroll: true });
    } catch {
      input.focus();
    }
    const length = input.value.length;
    input.setSelectionRange?.(length, length);
  };
  const hide = () => input.blur();
  // iOS focuses a field after the touch has ended without showing its keyboard, which would leave
  // the page looking open with nothing to type on. The keyboard button comes up there instead.
  const navigatorLike = windowTarget?.navigator;
  const needsTouch =
    /iPhone|iPad|iPod/.test(navigatorLike?.userAgent ?? "") ||
    (/Mac/.test(navigatorLike?.platform ?? "") && navigatorLike?.maxTouchPoints > 1);
  const field = (isText) => {
    if (!pageChrome) {
      const rakazoScreen = isText ? "text-field" : "no-text-field";
      windowTarget.ReactNativeWebView?.postMessage(JSON.stringify({ rakazoScreen }));
      return;
    }
    const open = documentTarget.activeElement === input;
    if (needsTouch) {
      button.classList.toggle("wanted", isText && !open);
      if (!isText && open && openedByTap) hide();
      return;
    }
    if (isText) {
      const byTap = openedByTap || !open;
      // Android's Back hides the keyboard but leaves the field focused; focusing it anew shows it.
      if (open) hide();
      show();
      openedByTap = byTap;
    } else if (open && openedByTap) {
      hide();
    }
  };
  const toggle = () => {
    if (!pageChrome) return;
    if (documentTarget.activeElement === input) hide();
    else show();
  };
  const onButtonPressStart = () => {
    if (documentTarget.activeElement === input) closeOnButtonClick = true;
  };
  const toggleKeyboard = () => {
    const shouldHide = closeOnButtonClick || documentTarget.activeElement === input;
    closeOnButtonClick = false;
    if (shouldHide) {
      hide();
      return;
    }
    // Offered for a tapped text field, so a tap elsewhere closes it, as where the tap opens it.
    openedByTap = button.classList.contains("wanted");
    show();
  };
  // iOS only shows the keyboard when focus happens inside the touch, and click is too late.
  const onKeyboardTouchEnd = (event) => {
    keyboardTouchAt = Date.now();
    if (event.cancelable) event.preventDefault();
    toggleKeyboard();
  };
  const onKeyboardClick = () => {
    if (Date.now() - keyboardTouchAt < 700) return;
    toggleKeyboard();
  };
  const onFocus = () => {
    button.classList.remove("wanted");
    setOpen(true);
  };
  const onBlur = () => {
    openedByTap = false;
    releaseHeldControl();
    setOpen(false);
  };
  const onInput = (event) => {
    if (!lastValue) resetInput();
    let newValue = event.target.value;
    const changes = mobileInputChanges(lastValue, newValue, event.target.selectionStart);
    if (
      typeof pasteText === "function" &&
      event.inputType === "insertFromPaste" &&
      changes.text &&
      pasteText(changes.text)
    ) {
      resetInput();
      return;
    }
    repeatBackspace(changes.backspaces);
    insertText(changes.text, false);

    const sent = Array.from(sentValue);
    sentValue = sent.slice(0, sent.length - changes.backspaces).join("") + changes.text;
    if (!composing && !event.isComposing) {
      // Keep the local history in the same order as the remote keys, even if input beat
      // selectionchange to a caret moved by the phone keyboard.
      newValue = sentValue;
      if (input.value !== newValue) input.value = newValue;
      restoreCaret();
    }
    if (newValue.length > 2 * DEFAULT_INPUT_LENGTH) {
      resetInput();
    } else if (newValue.length < 1) {
      resetInput();
      input.blur();
      setTimeout(() => input.focus(), 0);
    } else {
      lastValue = newValue;
    }
  };
  const activateKey = (name) => {
    if (name === "Control") {
      setControlLatched(!controlLatched);
      return;
    }
    const key = namedKey(name);
    if (!key) return;
    sendTap(key[0], key[1], false);
  };
  const onKeyPointerDown = (event) => {
    // Another button in the bar keeps the field focused too, but its touch must still become a click.
    if (!keyNameFromEvent(event) && event.type !== "mousedown") return;
    event.preventDefault();
  };
  const onKeyTouchEnd = (event) => {
    const name = keyNameFromEvent(event);
    if (!name) return;
    keyTouchAt = Date.now();
    if (event.cancelable) event.preventDefault();
    activateKey(name);
  };
  const onKeyClick = (event) => {
    const name = keyNameFromEvent(event);
    if (!name || Date.now() - keyTouchAt < 700) return;
    event.preventDefault?.();
    activateKey(name);
  };
  const isChromeTarget = (target) => {
    if (target === button || button.contains?.(target)) return true;
    if (button.parentElement?.contains?.(target)) return true;
    if (keyBar && (target === keyBar || keyBar.contains?.(target))) return true;
    return false;
  };
  const keepOpen = (event) => {
    if (documentTarget.activeElement !== input) return;
    // Let chrome controls (keyboard, paste, trackpad, keys) receive the tap.
    if (isChromeTarget(event.target)) return;
    event.preventDefault();
  };
  // Touch/pointer first: blur can run before a synthesized mousedown on mobile.
  const keepOpenEvents = ["pointerdown", "touchstart", "mousedown"];

  resetInput();
  const keyboard = new Keyboard(input);
  keyboard.onkeyevent = sendKeyEvent;
  keyboard.grab();
  if (pageChrome) {
    button.hidden = false;
    if (keyBar) keyBar.hidden = false;
  } else {
    input.setAttribute("aria-hidden", "true");
  }
  if (windowTarget) windowTarget.rakazoComputerKeyboard = { run, paste, field, toggle };
  for (const type of keepOpenEvents) button.addEventListener(type, onButtonPressStart);
  button.addEventListener("touchend", onKeyboardTouchEnd, { passive: false });
  button.addEventListener("click", onKeyboardClick);
  input.addEventListener("input", onInput);
  documentTarget.addEventListener("selectionchange", restoreCaret);
  input.addEventListener("compositionstart", onCompositionStart);
  input.addEventListener("compositionend", onCompositionEnd);
  input.addEventListener("focus", onFocus);
  input.addEventListener("blur", onBlur);
  if (keyBar) {
    for (const type of keepOpenEvents) {
      keyBar.addEventListener(type, onKeyPointerDown, { passive: false });
    }
    keyBar.addEventListener("touchend", onKeyTouchEnd, { passive: false });
    keyBar.addEventListener("click", onKeyClick);
  }
  visualViewport?.addEventListener("resize", updateVisibleViewport);
  visualViewport?.addEventListener("scroll", updateVisibleViewport);
  for (const type of keepOpenEvents) {
    documentTarget.documentElement.addEventListener(type, keepOpen, true);
  }

  return () => {
    releaseHeldControl();
    keyboard.ungrab?.();
    for (const type of keepOpenEvents) button.removeEventListener(type, onButtonPressStart);
    button.removeEventListener("touchend", onKeyboardTouchEnd);
    button.removeEventListener("click", onKeyboardClick);
    input.removeEventListener("input", onInput);
    documentTarget.removeEventListener("selectionchange", restoreCaret);
    input.removeEventListener("compositionstart", onCompositionStart);
    input.removeEventListener("compositionend", onCompositionEnd);
    input.removeEventListener("focus", onFocus);
    input.removeEventListener("blur", onBlur);
    if (keyBar) {
      for (const type of keepOpenEvents) keyBar.removeEventListener(type, onKeyPointerDown);
      keyBar.removeEventListener("touchend", onKeyTouchEnd);
      keyBar.removeEventListener("click", onKeyClick);
    }
    visualViewport?.removeEventListener("resize", updateVisibleViewport);
    visualViewport?.removeEventListener("scroll", updateVisibleViewport);
    viewportRoot.classList.remove("mobile-keyboard-open");
    clearVisibleViewport();
    for (const type of keepOpenEvents) {
      documentTarget.documentElement.removeEventListener(type, keepOpen, true);
    }
    if (windowTarget) delete windowTarget.rakazoComputerKeyboard;
  };
}
