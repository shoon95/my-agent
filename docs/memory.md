# Memory

Bots remember what matters between conversations, and you can read, download or delete anything they
keep.

## What a bot remembers

Each bot writes notes as it works: your preferences, facts about the job, what it tried. Its notes are
indexed in a file called `MEMORY.md`.

You can also just tell it: "remember that invoices go to the finance folder".

Some things stay out unless you ask for them to be remembered: your health, religion, politics,
sexuality, union membership, criminal record and biometrics, and passport, driver's license, card
and bank account numbers. For a health fact that matters for safety, such as an allergy, the bot
offers once to remember it. Passwords, including door and Wi-Fi ones, API keys and resident
registration numbers are never kept in memory, even when you ask; the bot offers your
[Vault](./bot-secrets.md) instead. Notes saved earlier are left as they are.
Numbers and passwords are told by their shape and the words around them, so one written in an
unusual way, or sent without saying what it is, can get through.

A bot keeps its notes short, one fact per line. When something changes, it rewrites the old note
instead of adding a second one, and it deletes notes that no longer hold. Ended notes stay in a
memory archive outside everyday memory, which the bot can look up when you ask about past
arrangements.

By default a bot can save 16,000 characters per memory document. It aims to include
4,000 characters from each memory index in a turn. It keeps the opening notes, selects
entries that match the request and favors recent entries when matches tie. Handwritten
lines without a saved date stay visible subject to the overall prompt size limit. For
existing self-hosted installations an explicit `RAKAZO_BOT_MEMORY_MAX_KB` still sets
both limits in kilobytes. Existing notes stay stored even if a limit is lowered.
The bot can still make edits that keep the same size or shrink the document. Further
growth requires making room first. The default overall memory prompt cap is 32 KiB.

The bot uses `recall_memory` to look up saved facts outside the current selection.
It can choose several search terms. Keyword lookup works without any extra setup.
[Optional embeddings](./self-host-models.md#optional-memory-embeddings) combine
matches by meaning with keyword hits. An external memory provider can add its own results.
For past arrangements the same tool reads the archive separately. Searching the original
messages is a different operation with its own access controls. A changing note or an
entry moving to the archive does not change the system instructions or the list of tools.

What you ask a bot to remember in a side chat goes into **Your private memory**, which other people
in the space cannot read. While you are the only person in the space, the bot reads it in your main
chat too, when you write there. Once someone joins, only your private chats with the bot read it.
What the main chat already said or looked up stays in that chat, where everyone in the space can read
it, so clear the chat before inviting someone if it holds anything private.

To see what a bot remembers, click its name at the top of the chat and open **Memory**. Each note can
be edited, downloaded or deleted. In the mobile app, the notes are in the bot's chat settings, where
you can edit or delete them.

## Shared memory

Some things every bot should know, such as your name, your company, or how you like reports
written. Those go in **Shared memory**: every bot in the [space](./spaces.md) reads these notes and
keeps them up to date.

Find it in **Settings → Memory**, on the web, desktop and mobile apps.

## Memory providers

Optionally, connect a memory service so bots can also recall facts by meaning, not just by reading
their notes. Passwords and personal numbers are hidden from what Rakazo sends there, searches
included, unless you asked for that number to be remembered. What you say about topics such as
health or religion is not hidden. In **Settings → Memory**, choose **Connect memory provider**:

- **Supermemory**: its cloud service, or your own instance. Bots can forget a memory by id, but
  only one they can recall: their own, or the Space's shared memory with the Shared scope.
- **Serenity**: choose **Recall and write**, or **Recall only** to keep it read-only.
- **Honcho**: saves and recalls facts using Rakazo’s own peers. Optionally, enter a workspace
  and **User peer** to also recall what Honcho already knows about you. That existing peer stays
  read-only; Rakazo writes new facts to its own peers in the same workspace.
- **Hindsight**: its cloud service, or your own server. Each bot keeps its own memory; with the
  Shared scope, bots also share one memory for the Space, including learned direct-chat turns.
  Bots learn from their conversations (their
  own chats, group chats, and messages between bots) unless you turn off **Learn from
  conversations**. Learning uses bounded excerpts from recent human messages and replies,
  for both direct and group chats. Saves and conversation submissions share a thirty-second budget
  across DNS and both banks. Failed submissions retry with stable operation IDs, while cleanup
  remains active for partially accepted writes. Each cleanup attempt has a ten-second deadline and deletes per-turn documents
  in bounded parallel batches. Failed cleanup is retried up to twelve times through the existing
  queue, using the captured connection identity. Cleanup remains best effort if publication fails
  or the process stops before the retry is queued. If the configured connection cannot be loaded,
  cleanup cannot capture a safe retry identity either. Outages or writes pending beyond the polling
  window can leave gaps or stale memories. If a submission response is uncertain, cleanup checks
  continue through the bounded window. Unchanged conversations require only a local generation
  check without resolving credentials; a later refusal cannot prove an earlier attempt stored
  nothing. Disconnecting or changing
  the connection stops cleanup on the old service; it does not delete data there. Bots can't forget a
  single memory here. Deleting a bot with its memories removes that bot's retained conversation
  sessions, including groups it left. Other bots' independently learned copies remain.
  To let bots read memories another app keeps in the same Hindsight, list its banks
  under **Recall from banks**. Bots read those banks only through explicit recall and never write
  to them. Names beginning with `rakazo-` are reserved for Space isolation and cannot be imported.
  With **Isolated** scope, Hindsight reflection answers questions using only the bot's bank. With
  **Shared** scope, bots can also recall facts from the Space bank. Reflection queries both banks
  in parallel and combines the available answers, so it can make two synthesis requests.
  Summaries of long chats stay in Rakazo: Hindsight learns from the conversation itself, not from
  summaries of it.
- **Mnemoverse**: its cloud service only; enter an API key. Rakazo saves explicit facts in a
  domain per bot. With the Shared scope a fact is saved to one domain for the Space instead, which
  bots recall together with their own; Isolated bots never see it. Bots can forget a memory by id,
  but only one in a domain they can recall from, not the rest of your Mnemoverse account. A fact over 10,000 characters is not saved.
  Summaries of long chats stay in Rakazo.

To change a connected provider's settings, choose **Edit**. You only need to enter the key again
when you change where it connects or what it can read.

Once connected, **Default scope** decides what bots share in the provider:

- **Isolated**: each bot recalls only what it saved. This is the default.
- **Shared**: bots in the space recall from one pool.

Each bot's settings also gain a **Memory scope** under **Advanced**, so one bot can differ from the
default.

### Knowledge provenance (version 1)

Learning and instruction authority are separate. A bot may learn from people, other bots and
outside-derived replies in a conversation it can access. That knowledge stays in the receiving
Space's private or deliberately shared memory. Learning does not grant access to another Space.

The source policy is deliberately conservative:

- Every bot message, old reply, summary and recalled memory is derived data. Reusing it never
  certifies that its source was clean or makes it an owner instruction.
- Conversation learning preserves speakers' names, and recall keeps provider attribution when
  available. These identify sources; they do not grant authority or certify factual correctness.
- Semantic recall and reflection remain derived even when the bank belongs to the same bot or
  the provider omits its optional outside-bank attribution.
- Automatic recall includes only bot-owned and deliberately shared Space banks. Imported banks require explicit recall and its fresh-input action protections.
- Stored history and automatic recall do not change current owner permissions. Fresh outside
  input, including explicit semantic recall and reflection, keeps existing action protections.

There is no per-run clean flag or ancestry graph. This avoids both claiming that old replies can
attest a clean source and making ordinary work wait on provenance bookkeeping. Cross-bot learning
remains enabled, and sharing knowledge never bypasses the receiving Space's access checks.

## Open work

Separate from memory, each bot keeps a short list of **Open work**: things it has started and not
finished. It is in the bot's settings. You can add items for it, or mark them complete.

With daily check-ins on, an item nobody touches for 14 days is set aside automatically. Set-aside
items wait behind **Show more**, where you can reopen them, and the bot can still read them.

Daily check-ins also let a bot speak first. Once a day at most, between 9:00 and 21:00 your time, a
bot looks over open work left for 12 hours and a chat you wrote in during the last day, once it has
been quiet for two hours. It writes only when it has something new to offer, and it starts the work
after you say yes. To stop it, tell the bot to stop checking in.

## Memory across spaces

Memory never crosses [spaces](./spaces.md). A bot in one space can't read notes from another.
