# Approvals

Decide how much a bot can do without asking you first.

## Choose a mode

Open **Settings → Approvals** and pick a **Mode**:

- **Ask**: the bot asks before any action that changes something, costs money or sends something
  out, such as sending an email or editing a document, and before reading a site you didn't name.
  Other reading doesn't ask.
- **Auto**: an approval model checks those actions against what you asked for. Actions that fit go
  ahead; the bot asks when one is off-task, or can't be undone and you didn't ask for it. Once the
  bot has read a page, an email, a file or another bot's message, the model also checks memory and
  skill saves, routines, setting changes, and anything on the bot's own computer that could send
  data out: commands, typing into a page or app, and opening a site you didn't name. Opening or
  searching a web mailbox such as Gmail or Naver Mail doesn't count, since its address goes only to
  the mail service; writing a new mail there still does. It never
  treats that text as your request, and asks when an action would send your data somewhere you
  didn't point to.
- **Never ask**: every action runs without waiting, except sending a text as you and, at times, a
  private detail (see [What always asks](#what-always-asks)). Only Block rules and your spending
  limit stop one.

The mode works the same in a routine and in a chat app you linked as in the app itself.

**Auto** needs an **Approval model**, set in **Settings → Models**. See [Models](./models.md).

> [!TIP]
> Start with **Ask** or **Auto**. As you approve the same action again and again, choose
> **Always allow** on the card and the bot stops asking for that one.

## Approval cards

When a bot needs a yes, it posts a card in the chat. It says in plain words what the bot is about to
do and why it asks, with who it goes to, what it costs and when it happens. Commands, web addresses
and the instructions a bot writes for itself stay under **Details**, on every kind of card:

- **Allow once**: just this time.
- **Always allow this tool**, or **Always allow** a site: stop asking for it.
- **Always allow for this routine**, on a card that changes a routine: stop asking about that one
  routine. Other routines still ask, and a card that makes or deletes one has no such button.
- **Deny**: the bot doesn't do it and carries on.

Cards never block the chat. Keep talking to the bot, and answer the card whenever you're ready. You
get a notification when a bot is waiting on you, if notifications are on in the bot's settings.

An approval card from a run nobody is watching, such as a routine, a webhook or another bot's
message, expires after 30 minutes by default. The bot doesn't do that action and says so in its
reply. If the run ends without notifying you, you get one notification a few minutes later that the
approval expired. `UNATTENDED_APPROVAL_EXPIRE_AFTER_MS` changes how long the card waits, for the
whole deployment (see [configuration](./self-host-configuration.md)); a card from a chat someone is
in stays open until answered.

**Do it again** on an expired card starts that one action over in the same chat, once. The old
request never runs: the bot checks how things stand now and asks you on a new card, which waits for
you. Only an Always allow rule you saved or Never ask skips that card, and your own computer always
asks. Someone else's text may have led to the action, so the rest of that run gets a webhook's
limits: whatever else it changes needs approval too, from you rather than the approval model, unless
an Always allow rule or Never ask covers it. Only the person the expired card waited for can press
it. It works even if the routine is now off or deleted, and the routine stays that way. If you removed
the bot or its access to the tool, the action isn't done.

## Allow and Block lists

Every **Always allow** choice is saved in **Settings → Approvals**. Switch any entry between
**Allow** and **Block**, or **Remove** it. A blocked action is refused without a card, in every
mode. **Preview** shows what would happen for a given tool before you change anything.

You can also ask a bot in chat, for example "stop asking me every time before you run a command".
The bot posts a card with the rule it would save, the rule
there now and where it applies; nothing changes until you choose **Apply now**. It can suggest
allowing, asking first, blocking, or removing your rule for one tool or one site. In **Never ask**
only a block takes effect, so there it only suggests adding or removing a block. It suggests loosening a rule only
while the conversation holds no tool result, page, email or another bot's message, and never in a
routine, a webhook or another bot's message; otherwise change it in **Settings → Approvals**.

To stop one bot from ever using a tool, open the bot's settings, expand **Advanced**, and use
**Disable a tool** under **Tools**.

## What always asks

In **Auto** and **Ask**, these always show a card, and **Always allow** doesn't skip it:

- Changing a bot's instructions, and accepting another owner's bot connection.
- A routine that watches a site address your own message didn't name. Allowing one visit to a site
  doesn't cover watching it.
- A routine that watches a command. In **Auto**, when you ask for it in the chat, the approval model
  checks it instead and the bot asks only if it doesn't fit what you asked for. A command that
  does more than run a script or read files, or names a web address, still asks.
- A payment, and a saved login or card the bot fills in.
- The first use of your own computer in a space, and of each app on it.
- Sending a text as you from Messages on your Mac.
- Sending out a private detail: a Korean resident registration, passport or driver's license number,
  a card number, a password or an API key, in a message, a form, a shared page or an app. The card
  names each one, masked. Sending the same one to the same place again in that run doesn't ask, nor
  does editing a shared page that already has it.
  Only the action's own text is read: a detail in an attached file or a picture, encoded in a link,
  or split over several actions is missed.

**Never ask** still shows a card for a suggested rule or a text sent as you, and for a private detail
when someone else started the run or outside content entered it. It refuses
another owner's bot connection when someone else started the run or outside content entered it.

## Spending limit

Once a bot can pay, with a card in the Vault or a connected wallet, **Settings → Approvals** also
shows a **Spending limit**: an amount, in US dollars, euros, pounds, shekels or Korean won, that
resets every day, week or month, or never. Days and months follow your timezone; weeks start on
Monday. It covers every bot and space on your account, and only you can change it.

Every payment counts against it, in every mode: a checkout's pay button at the total the page shows,
or the amount the button names if that is more, and a wallet purchase at its exact amount. A pay button counts when the bot's page browser recognizes
it as paying, the same presses that ask in **Ask** and **Auto**; on a computer without the page browser, nothing is
recognized, so only wallet purchases count. A payment that would go over the limit is refused before
anyone is asked, and the bot tells you. While a limit is set, a checkout whose total can't be read, or
is in another currency, is refused too. A wallet purchase that is denied, expires or fails stops
counting, and so does a press the page refused because it changed. A press that went through still
counts if the shop later declines it.

Choosing a payment method on a tab or radio option does not ask. A button that submits a form or
says **Place order** still asks, even when it is marked as a tab or radio option.

Below the limit, **Recent payments** lists the latest payments that count, with the site, the bot,
when and how much, whether or not a limit is set.

A page in another dollar or pound currency is counted as if it were in US dollars or pounds. That
is more than it costs for nearly all of them; a Cayman Islands dollar is worth a little more than a US
dollar, so a price in it counts a little less. A saved card pays whatever the shop charges, so the limit relies on
the total the page shows; only a wallet's single-use card holds the shop to the approved amount.

## Per space

Approval settings are account defaults that every [space](./spaces.md) follows. To give one space
different rules, open its settings and choose **Customize** next to **Approvals**.

## Organization policies

Owners and admins can turn off **Allow Never ask mode** or **Allow permanent approvals** in
**Settings → Organization → Policies**. In that organization's spaces, a saved Never ask mode
then acts as Ask, or saved Always allow rules stop applying, respectively. Turn off both to
prevent either shortcut. Auto review, Ask and Block rules still apply. Personal settings stay
intact for other organizations. Changes apply to subsequent tool checks, including in routines,
and do not interrupt actions already underway.
