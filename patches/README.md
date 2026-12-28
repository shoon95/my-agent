# Dependency patches

`pnpm patch` overrides wired through `patches:` in `pnpm-workspace.yaml`. Each
one exists because the locked release ships a bug this repository hits; each
entry says when the patch can go. The updater and sandbox-supervisor Dockerfiles
copy this folder next to the lockfile, so a patch applies in production images
too — removing one means editing `pnpm-workspace.yaml` and the lockfile
(`pnpm patch-remove <pkg>`).

## `dockerode@5.0.1.patch`

Docker builds: a BuildKit session was closed only when a build ended cleanly, so
every rejected or aborted build leaked a socket connection, and the session
request ignored the caller's abort signal, so an unanswered session held the
build forever. The patch closes the session when the build stream closes or the
build fails immediately, and passes the abort signal through. Drop once an
upgrade fixes the same leak upstream — check a failing build actually releases
its connection.

Introduced in #2703.

## `expo-speech@58.0.4.patch`

Mobile speech: `Speech.speak` started the native call and dropped its promise,
so a voice iOS could not load (or text over the length limit) rejected with
nothing listening. The app saw an unhandled rejection, and read-aloud waiting
for `onDone` or `onError` never finished. The patch passes that rejection to the
utterance's `onError` and clears its callbacks. Drop once expo-speech reports a
rejected `speak` through `onError` itself — check a speak with an unknown voice
identifier calls `onError`.

## `expo-sharing@58.0.23.patch`

Mobile share picker: dismissing the sheet cleared every staged file in the app
group, including ones Rakazo had already imported or was still reading. The app
releases each staged file itself once it has imported or discarded it, so the
blanket `removeAll()` deleted files another share still needed — the next share
opened empty or with a half-spent payload. The patch leaves the individual
cleanup in place and stops the module from clearing the whole payload on
dismiss. Drop when expo-sharing offers the per-file cleanup the app already does,
or stops clearing the app group when its sheet closes — re-verify by sharing a
file, dismissing the sheet, then sharing a second file.

Introduced in #6635.

## `fflate@0.8.3.patch`

Streaming `Deflate` (which `ZipDeflate` uses for account exports): on the first
push the match finder could reach into the empty, zero-filled part of its
window and emit distances pointing before the start of the data, producing
archives that unzip as "invalid distance". Applies upstream 101arrowz/fflate#261
(issues #260/#282), unreleased at 0.8.3; only the compressor's state changes,
decompression is untouched. Drop once fflate ships the fix — re-verify an
export containing a file that starts with zero bytes.

Introduced in #3694, which also carries the regression test.

## `react-native-enriched-markdown@1.2.0.patch`

On iOS and Android, tables size each column independently, so even two
columns can overflow a message. Spread spare width across compact tables.
For wider tables, keep narrow columns at their content width
and split the remaining space between wider ones, allowing scrolling
when wrapping would leave less than 76 points per wide column. On Android that
floor is 144 points: a cell that fits in 144 points stays on one line and the
table scrolls sideways instead of breaking short Korean words. Drop when both
native measurement and drawing fit columns to the available width upstream.

On Android, wide code blocks and tables reserve the first motion events to
distinguish sideways drags from vertical chat scrolling. Once a block takes
a horizontal drag, it cancels the chat’s swipe-to-reply gesture. The viewports
start at the physical left, and table layout preserves the user's scroll
position where it still fits. A code block's header buttons (copy, wrap) claim
their touch as checkboxes do, so the chat message's Pressable can't cancel the
tap. Drop when an upstream release handles these behaviors in a vertical chat
list inside a Pressable (#6368, #6369, #8404, #9167).

On iOS, text is measured at the unrounded width Yoga offers, but the frame it
lands in is rounded to whole pixels and can be a pixel narrower. A line that
only just fit then wraps once more, and the reply loses its last line (#7319).
The patch wraps measured text at the width rounded down to the pixel grid.
Drop on an upgrade whose shadow node takes the size the view laid out (1.3.0
does): check a long mixed CJK reply at several text sizes keeps its last line.

## `react-native-keyboard-controller@1.22.7.patch`

안드로이드는 창이 포커스를 갖지 않은 동안 온 자판 요청을 버린다. 그래서 두 곳에서 글 칸에 커서만 있고
자판이 뜨지 않았다.

- 새로 열린 창(`Modal`)의 글 칸. 창은 화면에 뜬 뒤에야 포커스를 받아서, `autoFocus`나 `onShow`의
  `focus()`는 그보다 이르다.
- 메뉴나 창을 닫으면서 커서를 주는 본 화면의 글 칸(메시지 메뉴의 "답장"). 본 화면이 아직 포커스를
  돌려받지 못했다.

이 라이브러리는 이미 모든 창이 뜨는 때와 커서가 옮겨 가는 때를 지켜보므로, 창이 포커스를 받은 뒤 글 칸에
커서가 있으면 자판을 다시 요청한다. React Native나 이 라이브러리가 같은 일을 하면 지운다. 비밀값 카드의
"계속"과 메시지 메뉴의 "답장"을 열 번씩 눌러 자판이 매번 뜨는지로 확인한다.

## `@expo__ui@58.1.1.patch`

SwiftUI bottom sheets request horizontal bars on the iPhone Duo outer display.
Drop when Expo UI exposes the vertical bar behavior on the presented sheet
content.

## `@daytona__sdk@0.231.0.patch`

Tar 8 creates archives as Web streams. Convert the stream to a Node readable
for object-storage uploads. Drop when the SDK version supports tar 8.

## `node-gyp@12.4.0.patch`

Tar 8 extracts from an input or a file. Save the downloaded headers to a temporary
file while calculating their checksum, extract the file, and remove it before
installing the headers. Drop when node-gyp supports tar 8.
