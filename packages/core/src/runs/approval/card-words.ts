import type { CardMark } from "@rakazo/contracts";

/**
 * The sentences and labels the server writes on approval cards, which apps show in their own
 * language (`packages/i18n/src/chat/approval-card.ts`). `{0}` stands for a value.
 */
export const CARD_PHRASES = {
  allow: "Allow {0}?",
  createSpace: "Create space “{0}”?",
  spaceApart:
    "Bots, groups, chats, files, memory, and integrations in this space stay separate from other spaces.",
  command: "Command",
  name: "Name",
  addEvent: "Add calendar event “{0}”?",
  addReminder: "Add reminder “{0}”?",
  completeReminder: "Complete reminder?",
  // Dates and times are ISO text and the last value an IANA zone. Apps write them out.
  day: "{0} · All day ({1})",
  days: "{0} – {1} · All day ({2})",
  moment: "{0} ({1})",
  span: "{0} – {1} ({2})",
  // Days with their names, such as `Mon 2026-12-28`, then `Every day` or `Mon, Wed` with hours.
  oneDay: "{0} ({1})",
  someDays: "{0} – {1} ({2})",
  weekHours: "{0} {1}–{2}",
  everyDays: "Repeats every {0} day(s)",
  everyWeeks: "Repeats every {0} week(s)",
  repeatCount: "{0} occurrences",
  location: "Location",
  calendar: "Calendar",
  list: "List",
  notes: "Notes",
  sendEmail: "Allow Send email → {0}?",
  to: "To",
  text: "Text",
  cc: "Cc",
  bcc: "Bcc",
  subject: "Subject",
  body: "Body",
  fetch: "Fetch {0}?",
  updateRoutine: "Update “{0}”?",
  resumeRoutine: "Turn “{0}” back on?",
  pauseRoutine: "Pause “{0}”?",
  whyUnexplained: "Nothing here could put this change in plain words. If you're not sure, deny it.",
  changesWork: "Changes what the bot does each time.",
  // The sites and email addresses that instructions name for the first time.
  newAddresses: "New addresses in it",
  sendsToApp: "Send replies to linked messaging app",
  payOn: "Pay on {0}?",
  payHere: "Complete a payment on this page?",
  sendOn: "Send this on {0}?",
  sendHere: "Send this from the page?",
  sendUnchecked: "Read from the page. The bot has not checked it.",
  payWith: "Pay with {0} on {1}?",
  signIn: "Sign in to {0} with {1}?",
  typesCode: "This types the login's authenticator code.",
  newKey: "Create a key on {0} and save it as {1}?",
  registerApp: "Register this app with {0} for you?",
  registeredFor: "Lets you connect by signing in: {0}",
  agreeTo: "You agree to: {0}",
  replacesRegistration:
    "This replaces the registration saved before. Apps already connected keep working.",
  keyPermissions: "Permissions: {0}",
  keySelected: "Selected on the page: {0}",
  keyButton: "Button to press: {0}",
  keySentTo: "Used only at {0}",
  keyForCommands: "Used by commands this bot runs",
  connectMail: "Connect {0}?",
  mailReads: "Reads received and sent mail. Never sends, changes or deletes it.",
  mailPassword:
    "Creates an app password on {0} for this connection. Nobody sees it, and the server keeps it encrypted.",
  mailChecks: "Checks new mail four times a day and tells you what matters.",
  mailTurnsOnChecks: "Turns your assistant's own suggestions back on. They are off now.",
  codeFor: "Code for {0}",
  runOnComputer: "Run on your computer?",
  useApp: "Use {0} on your computer?",
  runShell: "Allow Shell?",
  connectKeys: "Connect this bot to the service that keeps your API keys?",
  call: "Call {0} at {1}?",
  goal: "Goal",
  language: "Language",
  mayShare: "May share {0}",
  saysAi: "Says it is an AI assistant calling for you. The call is transcribed.",
  hangsUp: "Hangs up after {0} minutes at most.",
  newNumber: "Sets up a phone number for your calls.",
  callsKorea: "Calls South Korea. International rates may apply.",
  nationwide: "A nationwide number like this one may not connect from abroad.",
  shareScreen: "Allow sharing a screenshot of the bot's full display in this chat?",
  archiveBot: "Allow Archive bot ({0})?",
  typeOn: "Type this on {0}?",
  typeHere: "Type this on the page?",
  askForTime: "Ask {0} for a shared time?",
  tellsSchedule:
    "There is little time to choose from, so they could guess most of your schedule then.",
  seesFreeTimes: "They may see a few times when your calendar is free.",
  tellsDecline: "If you declined their request in the last two days, they will be able to tell.",
  date: "Date",
  meetingLength: "Meeting length",
  minutes: "{0} minutes",
  shownHours: "Days and hours you show them",
  // The phone's own time, such as `07:00`, and the parts of a length, such as `1 hour 30 minutes`.
  setAlarm: "Set an alarm for {0} on your phone?",
  startTimer: "Start a timer for {0} on your phone?",
  openAlarms: "Open the alarm list on your phone?",
  openTimers: "Open the timer list on your phone?",
  // A day as in `oneDay`, on the phone's own calendar, then days as in `weekHours`.
  phoneDay: "{0}",
  repeats: "Repeats",
  weekdays: "{0}",
  label: "Label",
  clockApp: "The bot can't change or delete alarms and timers. You can do that in the clock app.",
  // The words of the bot settings screens, which show and undo the same changes.
  changeSettings: "Change {0}’s settings?",
  seenByBots: "How other bots see it",
  notifies: "Get notified when this Bot finishes or needs input",
  checksDaily: "Daily check-ins on unfinished work",
  avatar: "Avatar",
  readsAloud: "Read replies aloud",
  voice: "Voice",
  accountVoice: "Account default",
  shortTexts: "Reply in short texts",
  teamChats: "Reads in team chats",
  everyMessage: "Every message",
  mentionsOnly: "Mentions only",
  memory: "Memory",
  sharedMemory: "Shared",
  ownMemory: "Isolated",
  disablesTools: "Disable a tool",
  computer: "Computer",
  ownComputer: "Own computer",
  teamComputer: "Team Computer",
  teamChatRules: "Team chat rules",
  on: "On",
  off: "Off",
  changeModel: "Change the model of {0}?",
  model: "Model",
  defaultModel: "Default model",
  thinking: "Thinking",
  // The level's stored name, for which apps have a word of their own.
  thinkingLevel: "{0}",
  default: "Default",
  createGroup: "Create group “{0}”?",
  updateGroup: "Update group “{0}”?",
  members: "Members",
  bot: "Bot",
  group: "Group",
  addsBots: "Add to group",
  removesBots: "Remove from group",
  createRoutine: "Create routine “{0}”?",
  // What a routine watches and how often, or that the bot made its own check for it.
  watches: "What to watch",
  checkEvery: "Check every",
  ownCheck: "A check the bot made",
  scheduleFor: "Schedule “{0}” for {1}?",
  schedule: "Schedule",
  oneTime: "One-time",
  // The schedule in words, its cron and its zone. Apps word the cron themselves.
  cron: "{0} ({1}, {2})",
  nextRun: "Next run",
  ends: "Ends",
  triggers: "Triggers",
  webhook: "Webhook",
  gitEvent: "Git event",
  chatMessage: "{0} message",
  emailTrigger: "Email",
  whoStarts: "Who can start it",
  onlyMe: "Only me",
  anyoneAt: "Anyone at @{0}",
  onlyContains: "Only when it contains",
  // The stored name of a field of an event, or `user` or `sender` for who it is from.
  eventField: "{0}",
  instructions: "Instructions",
  // What the built-in tools make, send or forget, and what they call their values.
  generateImage: "Allow Generate image?",
  generateVideo: "Allow Generate video?",
  checkVideo: "Check on the video?",
  seconds: "{0} seconds",
  createNote: "Allow Create note → {0}?",
  sendMacMessage: "Allow Send mac message?",
  forgetMemory: "Allow Forget memory?",
  title: "Title",
  description: "Description",
  reason: "Reason",
  image: "Image",
  attachment: "Attachment",
  reply: "Reply",
  yes: "Yes",
  no: "No",
  paidRequest: "Request {0}?",
  headers: "Headers",
  draftMail: "Allow Draft mac mail → {0}?",
  claimEmail: "Allow Claim email address?",
  sendFeedback: "Send feedback",
  bug: "Bug",
  feedback: "Feedback",
  deleteEmail: "Allow Delete email?",
  delete: 'Delete "{0}"?',
  forGood: "This can't be undone.",
  kind: "Kind",
  memoryDocument: "Shared memory",
  secret: "Secret",
  skill: "Skill",
  mcpServer: "MCP server",
  // A shared page: what a save changes, and who sees it at once.
  updatePage: "Update shared page “{0}”?",
  whoOpens: "Who can open this page",
  anyoneWithLink: "Anyone with the link",
  somePeople: "Specific people",
  pinPage: "Pin to sidebar",
  unpinPage: "Unpin from sidebar",
  // Steps on the screen of the person's own computer.
  click: "Click",
  typeText: "Type text",
  change: "Change",
  pressKey: "Press key",
  scroll: "Scroll",
  menuBar: "Menu bar",
  wait: "Wait",
  // A saved approval rule, in the words of the approval settings: what it does, where and until
  // when. `{1}` is `alwaysAllow`, `alwaysAsk` or `block`.
  setRule: "Set “{0}” to “{1}”?",
  removeRule: "Remove your rule for “{0}”?",
  accountRule:
    "Applies to your bots in every Space that follows your account approvals, until you change it in Settings → Approvals.",
  spaceRule: "Applies to your bots in this Space, until you change it in Settings → Approvals.",
  siteRule:
    "The rule covers fetching, paid requests and new routines that watch this site. Browser pages are not affected.",
  siteAllowed:
    "The rule covers fetching, paid requests and the review of browser pages. Routines that watch this site still ask.",
  current: "Current",
  alwaysAllow: "Always allow",
  alwaysAsk: "Always ask",
  block: "Block",
  blocked: "Blocked",
  none: "None",
  // A built-in tool that apps know by its English name, with what it goes to after an arrow.
  allowOwn: "Allow {0}?",
  // Any other built-in tool, by its English name.
  allowTool: "Allow {0}?",
  openPage: "Open {0}?",
  usePage: "Let the bot press and type on this web page?",
  useBotComputer: "Let the bot press and type on its own computer?",
  openBotApp: "Let the bot open an app on its own computer?",
  // Why a card asks, where the approval model gave no reason of its own.
  whySettings: "Your settings have the bot ask before it does this.",
  whyAlways: "The bot always asks before it does this.",
  whyUnsure: "The safety check wasn't sure about this, so the bot asks you first.",
  whyUnchecked: "The safety check couldn't finish, so the bot asks you first.",
  whyTooLong: "This is too long for the safety check, so the bot asks you first.",
  whyNoChecker:
    "The safety check couldn't run, so the bot asks you first. You can choose its approval model in Settings → Models.",
  // `{0}` is `Approve` or `Decline`.
  answerConnection: "{0} connection with “{1}”?",
  childInstructions: "Replace the instructions of {0}?",
  updateInstructions: "Update instructions?",
  secretRequest: "Send a request to {0} with your secret “{1}”?",
  paidService: "Use the paid service “{0}” for up to {1}?",
  category: "Category",
  file: "File",
  input: "Input",
  message: "Message",
  pullRequest: "Pull request",
  routine: "Routine",
  timeZone: "Time zone",
  runAt: "Run at",
  // `{1}` is `minutes`, `hours` or `days`.
  interval: "Every {0} {1}",
  inChat: "In this chat",
  starts: "Starts",
  owner: "Owner",
  priority: "Priority",
  low: "Low",
  normal: "Normal",
  high: "High",
  urgent: "Urgent",
  amount: "Amount",
} as const;
export type CardPhrase = keyof typeof CARD_PHRASES;

/** A card's English text, and where the sentences above and their values stand in it. */
export type WordedText = { text: string; marks: CardMark[] };
type Span = CardMark["at"];

/** The sentence in English, marked. */
export function say(phrase: CardPhrase, ...values: string[]): WordedText {
  let text = "";
  const spans: Span[] = [];
  // Split at `{0}`, every second piece is the number of a value.
  CARD_PHRASES[phrase].split(/\{(\d)\}/).forEach((piece, index) => {
    const start = text.length;
    // No card text holds a NUL, so a mark without its value matches nothing.
    text += index % 2 ? (values[Number(piece)] ?? "\0") : piece;
    if (index % 2) spans[Number(piece)] = [start, text.length];
  });
  const mark = { at: [0, text.length] as Span, say: phrase };
  return { text, marks: [spans.length ? { ...mark, values: spans } : mark] };
}

/** 카드의 물음에서 앱 언어로 바꿀 자리. 지침 변경 카드는 자리 없이 저장되므로 여기서 만든다. */
export function askMarks(ask: {
  words?: { text?: CardMark[] };
  instructionUpdate?: unknown;
}): CardMark[] | undefined {
  return ask.words?.text ?? (ask.instructionUpdate ? say("updateInstructions").marks : undefined);
}

export function moveMark({ at, say, values }: CardMark, by: number): CardMark {
  const move = ([from, to]: Span): Span => [from + by, to + by];
  return { at: move(at), say, ...(values ? { values: values.map(move) } : {}) };
}

export function joinWords(parts: (string | WordedText)[], separator = ""): WordedText {
  let text = "";
  const marks: CardMark[] = [];
  parts.forEach((part, index) => {
    if (index) text += separator;
    const start = text.length;
    if (typeof part === "string") {
      text += part;
      return;
    }
    marks.push(...part.marks.map((mark) => moveMark(mark, start)));
    text += part.text;
  });
  return { text, marks };
}

/** Marks a name with its value, which apps draw apart. Not a sentence, so older apps skip it. */
export const ROW_MARK = "row";

/** Marks a line that names an action, so that apps can count those they do not show. */
const ACTION = "action";

export const actionName = (name: string): WordedText => ({
  text: name,
  marks: [{ at: [0, name.length], say: ACTION }],
});

/** Marks what the bot is about to do and why it asks, which apps show as plain text above the rest. */
export const EXPLAINS_MARK = "explains";

export function explanation(words: string | WordedText): WordedText {
  const { text, marks } = joinWords([words]);
  return { text, marks: [{ at: [0, text.length], say: EXPLAINS_MARK }, ...marks] };
}

/**
 * Lines of the value after the first are indented, so none reads as another name. A value the
 * server chose, such as `On`, is a phrase of its own.
 */
export function row(name: string | WordedText, value: string | WordedText): WordedText {
  const label = joinWords([name]);
  const chosen = joinWords([value]);
  const from = label.text.length + 2;
  const text = `${label.text}: ${chosen.text.replaceAll("\n", "\n  ")}`;
  const values: Span[] = [
    [0, label.text.length],
    [from, text.length],
  ];
  const inside = [...label.marks, ...chosen.marks.map((mark) => moveMark(mark, from))];
  return { text, marks: [{ at: [0, text.length], say: ROW_MARK, values }, ...inside] };
}

/** Redacts or cuts the text. Marks from the first change on no longer fit, so they are dropped. */
export function cleanWords(
  { text, marks }: WordedText,
  clean: (text: string) => string,
): WordedText {
  const cleaned = clean(text);
  let same = 0;
  while (same < cleaned.length && cleaned[same] === text[same]) same++;
  return { text: cleaned, marks: marks.filter(({ at }) => at[1] <= same) };
}

/**
 * The text with each marked sentence as `word` puts it, and everything else as stored. A mark
 * counts only where the text is that English sentence to the letter, so a card never shows
 * anything that its stored text does not say.
 */
export function wordCard(
  text: string,
  marks: CardMark[] | undefined,
  word: (phrase: CardPhrase, values: string[]) => string,
): string {
  let shown = "";
  let from = 0;
  for (const { at, say: phrase, values = [] } of marks ?? []) {
    const [start, end] = at;
    if (start < from || end < start || !isCardPhrase(phrase)) continue;
    const stored = text.slice(start, end);
    const parts = values.map(([first, last]) => text.slice(first, last));
    if (say(phrase, ...parts).text !== stored) continue;
    shown += text.slice(from, start) + (word(phrase, parts) || stored);
    from = end;
  }
  return shown + text.slice(from);
}

/**
 * One name with its value, or text that stands alone, such as the name of an action or a
 * `sentence` of the card's own. One that `explains` says what the bot is about to do and why it
 * asks, or with a name, a fact of it, such as when it runs.
 */
export type CardRow = {
  name?: string;
  text: string;
  action?: true;
  sentence?: true;
  explains?: true;
};

/** The card's text in the rows its marks name, each as `wordCard` shows it. */
export function cardRows(
  text: string,
  marks: CardMark[] = [],
  word: (phrase: CardPhrase, values: string[]) => string,
): CardRow[] {
  const rows: CardRow[] = [];
  const part = ([start, end]: Span) => {
    const inside = marks.filter(({ at }) => at[0] >= start && at[1] <= end);
    const moves = inside.map((mark) => moveMark(mark, -start));
    return wordCard(text.slice(start, end), moves, word);
  };
  const lines = (indented: string) => indented.replaceAll("\n  ", "\n");
  // Like a sentence, a row counts only where the text is that row to the letter.
  const namedRow = ({ at, values: [name, value] = [] }: CardMark): CardRow | undefined =>
    name &&
    value &&
    row(text.slice(...name), lines(text.slice(...value))).text === text.slice(...at)
      ? { name: part(name), text: lines(part(value)) }
      : undefined;
  let from = 0;
  const alone = (end: number) => {
    // Without the line breaks that part it from the rows around it.
    const between = part([from, end]).replace(/^\n|\n$/g, "");
    const worded = marks.some(({ at, say }) => at[0] >= from && at[1] <= end && say !== ROW_MARK);
    if (between) rows.push({ text: between, ...(worded ? { sentence: true } : {}) });
  };
  for (const mark of marks) {
    const { at, say } = mark;
    if (at[0] < from) continue;
    const line = text.slice(...at);
    if (say === EXPLAINS_MARK && line) {
      alone(at[0]);
      const named = marks.find((mark) => mark.say === ROW_MARK && `${mark.at}` === `${at}`);
      const inside = named && namedRow(named);
      rows.push({ ...(inside ?? { text: part(at) }), explains: true });
      from = at[1];
      continue;
    }
    if (say === ACTION && line) {
      // The empty line above an action stays with it.
      const apart = text.slice(from, at[0]).endsWith("\n\n") ? "\n" : "";
      alone(at[0]);
      rows.push({ text: apart + line, action: true });
      from = at[1];
      continue;
    }
    const inside = say === ROW_MARK && namedRow(mark);
    if (!inside) continue;
    alone(at[0]);
    rows.push(inside);
    from = at[1];
  }
  alone(text.length);
  return rows;
}

/** A newer server can name a sentence that this app does not know. */
function isCardPhrase(name: string): name is CardPhrase {
  return Object.hasOwn(CARD_PHRASES, name);
}
