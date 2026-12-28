export function mobileInputChanges(
  oldValue: string,
  newValue: string,
  selectionStart?: number | null,
): { backspaces: number; text: string };

export function isTouchBrowser(
  navigatorLike?: { maxTouchPoints?: number },
  windowLike?: object,
): boolean;

export function isTextCursor(
  image:
    | { rgbaPixels: ArrayLike<number>; w: number; h: number; hotx: number; hoty: number }
    | null
    | undefined,
): boolean;

export function attachTouchScreen(
  rfb: {
    viewOnly?: boolean;
    _cursorImage?: unknown;
    _screenSize?: () => { w: number; h: number };
    addEventListener?: (type: string, listener: () => void) => void;
    removeEventListener?: (type: string, listener: () => void) => void;
  },
  options: {
    surface: unknown;
    viewControls?: unknown;
    documentTarget?: unknown;
    onTextField?: (isText: boolean) => void;
    onThreeFingerTap?: () => void;
  },
): () => void;

export function attachMobileKeyboard(
  rfb: {
    viewOnly?: boolean;
    focusOnClick?: boolean;
    sendKey: (keysym: number, code?: string, down?: boolean) => void;
  },
  options: {
    button: unknown;
    input: unknown;
    keyBar?: unknown;
    Keyboard: unknown;
    backspaceKeysym: number;
    lookupKeysym: (codePoint: number) => number;
    pasteText?: (text: string) => boolean;
    documentTarget?: unknown;
    windowTarget?: unknown;
  },
): () => void;
