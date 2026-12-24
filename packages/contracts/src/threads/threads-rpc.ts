import { eventIterator, oc } from "@orpc/contract";
import * as z from "zod";
import { IncomingBotCallSchema } from "../bots/bot.js";
import { LOGIN_FIELD_LIMIT, LoginFieldInput } from "../bots/bot-secrets.js";
import { Id } from "../ids.js";
import {
  TOOL_QUESTION_FIELDS_MAX,
  ToolQuestionValueSchema,
} from "../integrations/tool-question.js";
import { NativeCalendarDeviceKey } from "../native-device/device-key.js";
import { NativeCalendarRequest } from "../native-device/native-device.js";
import { CalendarResponse } from "../personal-calendar/personal-calendar.js";
import { botId } from "../rpc/inputs.js";
import { SpaceChangeKind } from "../spaces/space.js";
import { ProductEventSchema } from "./events.js";
import {
  ExternalConversationAsksSchema,
  ExternalConversationPolicySchema,
  UpdateExternalConversationPolicyInput,
} from "./external-conversations.js";
import { MessageReactionSchema } from "./reactions.js";
import {
  ChatFindOutputSchema,
  SEARCH_QUERY_MAX_LENGTH,
  SearchQueryOutputSchema,
} from "./search.js";
import { ChatAlertSchema, ThreadMessagePageSchema, ThreadSnapshotSchema } from "./thread.js";
import { CartItemSchema, PinnedMessageSchema } from "./thread-message.js";
import {
  chatTarget,
  MessageClientNonce,
  mainChatTarget,
  threadSendInput,
  threadSendOutput,
  threadSendWithRoutinesInput,
  threadTarget,
} from "./thread-send.js";

/** An answer to a run's waiting card, in whichever conversation the input names. */
const answerFields = {
  /** A tap applies only to the approval the caller saw. */
  approvalEffectId: Id.optional(),
  runId: Id,
  messageId: Id,
  answer: z.string(),
  /** Carries the call id for an answer spoken during a call. */
  clientNonce: MessageClientNonce.optional(),
  /** A login card's answer, one per requested field; `answer` is then empty. */
  fields: z.array(LoginFieldInput).min(1).max(LOGIN_FIELD_LIMIT).optional(),
  /** A login card's answer from apps that predate `fields`; `answer` carries its password. */
  username: z.string().min(1).max(512).optional(),
  /** Only for a login card: use the login for this run only instead of saving it. */
  remember: z.literal(false).optional(),
  /** Turns down a pending secret request; `answer` is then empty. */
  dismiss: z.literal(true).optional(),
};
/** What every waiting-card answer carries, whichever conversation it is in. */
export type CardAnswer = z.infer<z.ZodObject<typeof answerFields>>;

const savesLogin = (input: CardAnswer) =>
  input.remember === undefined || Boolean(input.fields ?? input.username);
const SAVES_LOGIN = {
  message: "Only a website login can be used without saving it",
  path: ["remember"],
};
const answersOrDismisses = (input: CardAnswer) =>
  input.dismiss
    ? input.answer === "" && !input.username && !input.fields && !input.clientNonce
    : input.fields
      ? input.answer === "" && !input.username
      : input.answer.length > 0;
const ANSWERS_OR_DISMISSES = "Send either an answer or a dismissal";

const externalConversationTarget = z.object({ externalConversationId: Id });
const cartTarget = chatTarget.safeExtend({ expectedThreadId: Id });

/** 이 봇의 모델로 임시 대화를 열 수 없는 까닭. 여는 요청도 같은 코드로 거절된다. */
const TemporaryChatRefusal = z.enum([
  /** 로그인한 CLI로 도는 모델이라 대화가 CLI의 파일에 남는다. */
  "TEMPORARY_CHAT_MODEL",
  /** 이 서버의 Claude Code에 setup token이 없다. */
  "TEMPORARY_CHAT_SETUP_TOKEN",
]);
export type TemporaryChatRefusal = z.infer<typeof TemporaryChatRefusal>;

export const threadsRpc = {
  threads: {
    /**
     * 열려 있는 임시 대화는 `temporary`를 보낸 앱에만 준다. 모르는 앱은 그것을 보통 곁가지로 보여
     * 줄 것이기 때문이다. 임시 대화에는 `temporaryUntil`이 있고 `question`은 비어 있다.
     */
    sideChats: oc.input(botId.extend({ temporary: z.literal(true).optional() })).output(
      z.array(
        z.object({
          id: Id,
          messageId: Id,
          question: z.string(),
          temporaryUntil: z.iso.datetime().optional(),
        }),
      ),
    ),
    startSideChat: oc
      .input(botId.extend({ messageId: Id, clientNonce: Id.max(200).optional() }))
      .output(z.object({ id: Id })),
    temporaryChatSupport: oc
      .input(botId)
      .output(z.object({ refusal: TemporaryChatRefusal.nullable() })),
    /**
     * `startSideChat`과 이름이 다르므로 이것을 모르는 서버는 거절한다. 보통 대화를 여는 일은 없다.
     * 같은 자리에 아직 아무 말도 없는 임시 대화가 있으면 그것을 준다. 상한이 차면 가장 오래 비어 있던
     * 임시 대화를 지우고 연다. 모두 말을 나눈 대화면 `TEMPORARY_CHAT_LIMIT`로, 모델 때문에 못 열면
     * `TemporaryChatRefusal`로 거절한다.
     */
    openTemporaryChat: oc
      .input(botId.extend({ messageId: Id }))
      .output(z.object({ id: Id, temporaryUntil: z.iso.datetime() })),
    /**
     * 내가 이 공간의 모든 봇에 열어 둔 임시 대화, 먼저 끝나는 것부터. 상한이 찼을 때 끝낼 것을 고르게
     * 한다. 무엇을 말했는지는 주지 않고, 더는 볼 수 없는 봇이면 `botName`이 비어 있다. `botId`와
     * `messageId`는 그 대화를 여는 데 쓴다. 볼 수 없는 봇이거나, 봇의 대화 방식이 바뀌어 매단 본
     * 대화를 이제 쓰지 않으면 null이다. 그런 대화는 끝낼 수만 있다.
     */
    temporaryChats: oc.output(
      z.array(
        z.object({
          id: Id,
          botId: Id.nullable(),
          messageId: Id.nullable(),
          botName: z.string(),
          /** 보관한 봇이다. 대화를 읽고 지울 수만 있다. */
          botArchived: z.boolean().optional(),
          temporaryUntil: z.iso.datetime(),
        }),
      ),
    ),
    /**
     * 이미 끝난 대화는 남의 대화처럼 NOT_FOUND다: 지운 대화는 흔적이 없어 서버가 가를 수 없다.
     * 폰은 NOT_FOUND를 끝난 것으로 보고, 웹은 `temporaryChats`에 없는 것까지 보고 정한다.
     */
    closeTemporaryChat: oc
      .input(z.object({ sideThreadId: Id }))
      .output(z.object({ ok: z.literal(true) })),
    head: oc.input(chatTarget).output(
      z.object({
        threadId: Id,
        cursor: z.number().int().min(-1),
      }),
    ),
    get: oc.input(chatTarget).output(ThreadSnapshotSchema),
    messages: oc
      .input(
        chatTarget.safeExtend({
          before: z.number().int().nonnegative().optional(),
          includePeerRuns: z.boolean().optional(),
          includePeerReceipts: z.boolean().optional(),
          around: z
            .object({
              messageId: Id.optional(),
              seq: z.number().int().nonnegative().optional(),
            })
            .optional(),
        }),
      )
      .output(ThreadMessagePageSchema),
    /** The whole chat as a Markdown file, for anyone who can read it. */
    exportMarkdown: oc
      .input(mainChatTarget)
      .output(z.object({ fileName: z.string(), markdown: z.string() })),
    subscribe: oc
      .input(chatTarget.safeExtend({ cursor: z.number().int().min(-1) }))
      .output(eventIterator(ProductEventSchema)),
    send: oc.input(threadSendInput).output(threadSendOutput),
    /**
     * A send that also test-runs the mentioned routines: the message and every run commit
     * together, keyed by the nonce. A separate procedure, because an API without it must
     * reject the call rather than strip the routines and send only the text.
     */
    sendWithRoutines: oc
      .input(threadSendWithRoutinesInput)
      .output(z.object({ routineRunIds: z.array(Id), send: threadSendOutput.optional() })),
    nativeCalendarPending: oc
      .input(botId.extend({ deviceKey: NativeCalendarDeviceKey }))
      .output(z.array(NativeCalendarRequest)),
    nativeCalendarClaim: oc
      .input(
        NativeCalendarRequest.pick({ id: true, runId: true, threadId: true }).extend({
          deviceKey: NativeCalendarDeviceKey,
          attemptId: z.uuidv4().optional(),
        }),
      )
      .output(NativeCalendarRequest.nullable()),
    nativeCalendarResult: oc
      .input(
        NativeCalendarRequest.pick({ id: true, runId: true, threadId: true }).extend({
          deviceKey: NativeCalendarDeviceKey,
          attemptId: z.uuidv4().optional(),
          response: CalendarResponse,
        }),
      )
      .output(z.object({ accepted: z.boolean() })),
    /** Its own procedure: a server without it refuses, where `search.query` would drop the chat. */
    find: oc
      .input(chatTarget.safeExtend({ q: z.string().max(SEARCH_QUERY_MAX_LENGTH) }))
      .output(ChatFindOutputSchema),
    pins: oc.input(chatTarget).output(z.array(PinnedMessageSchema)),
    createReplyPage: oc
      .input(chatTarget.safeExtend({ messageId: Id }))
      .output(z.object({ pageId: Id })),
    setPin: oc
      .input(chatTarget.safeExtend({ messageId: Id, pinned: z.boolean() }))
      .output(z.object({ ok: z.literal(true) })),
    cart: oc
      .input(cartTarget.safeExtend({ checkout: z.object({ botId: Id.optional() }).optional() }))
      .output(z.array(CartItemSchema)),
    addCartItem: oc
      .input(
        cartTarget.safeExtend({
          messageId: Id,
          index: z.number().int().nonnegative(),
        }),
      )
      .output(z.object({ ok: z.literal(true) })),
    clearCart: oc
      .input(
        cartTarget.safeExtend({
          only: z.array(Id).min(1).max(50),
        }),
      )
      .output(z.object({ ok: z.literal(true) })),
    react: oc
      .input(
        chatTarget.safeExtend({
          messageId: Id,
          reaction: MessageReactionSchema,
          clientNonce: MessageClientNonce,
        }),
      )
      .output(z.object({ ok: z.literal(true), runIds: z.array(Id).optional() })),
    skipImage: oc
      .input(chatTarget.safeExtend({ messageId: Id, artifactId: Id }))
      .output(z.object({ ok: z.literal(true) })),
    stop: oc.input(chatTarget).output(z.object({ ok: z.literal(true) })),
    /** Runs a failed reply again from the message that started it. */
    retry: oc.input(chatTarget.safeExtend({ runId: Id })).output(z.object({ runId: Id })),
    /** Asks once for the action of an expired approval card again, in a new run; a repeat does nothing. */
    redoApproval: oc
      .input(
        chatTarget.safeExtend({
          messageId: Id,
          /** The request the chat shows, in the person's language. */
          text: z.string().trim().min(1).max(200),
        }),
      )
      .output(z.object({ ok: z.literal(true) })),
    // Its own route, so a server without it refuses rather than stopping the whole chat.
    stopHelper: oc
      .input(chatTarget.safeExtend({ messageId: Id }))
      .output(z.object({ ok: z.literal(true) })),
    followUp: oc
      .input(
        mainChatTarget.safeExtend({
          text: z.string().min(1),
          /** Carries the call id, so a turn taken mid-run stays in the call's card. */
          clientNonce: MessageClientNonce.optional(),
          /** The chat the call is in; refused when the bot's chat for this person moved. */
          expectedThreadId: Id.optional(),
        }),
      )
      .output(z.object({ ok: z.literal(true) })),
    /** The client hung up: close the call card and let the bot finish what was asked on it. */
    endCall: oc
      // ":" separates the call id from the nonce suffix, so it can never appear inside one.
      .input(
        botId.safeExtend({
          callId: z
            .string()
            .min(1)
            .max(200)
            .regex(/^[^:]+$/),
          /** How long the call was connected, measured from pickup on the caller's client. */
          durationSeconds: z
            .number()
            .int()
            .nonnegative()
            .max(7 * 24 * 60 * 60)
            .optional(),
        }),
      )
      .output(z.object({ ok: z.literal(true) })),
    /** The user picked up the bot's call: returns what the bot opens with. */
    answerCall: oc
      .input(
        botId.safeExtend({
          callId: z
            .string()
            .min(1)
            .max(200)
            .regex(/^[^:]+$/),
          answerKey: z.uuid().optional(),
        }),
      )
      .output(
        z.object({ opening: z.string(), reason: z.string(), answerKey: z.uuid().optional() }),
      ),
    /** Acknowledge that the answering client received and saved its pickup. */
    confirmCallAnswer: oc
      .input(botId.safeExtend({ callId: z.uuid(), answerKey: z.uuid() }))
      .output(z.object({ ok: z.literal(true) })),
    /** Release an unanswered pickup whose response could not reach its client. */
    releaseCallAnswer: oc
      .input(botId.safeExtend({ callId: z.uuid(), answerKey: z.uuid() }))
      .output(z.object({ ok: z.literal(true) })),
    /** The user turned the bot's call down, asked for it later, or it rang out. */
    declineCall: oc
      .input(
        botId.safeExtend({
          callId: z
            .string()
            .min(1)
            .max(200)
            .regex(/^[^:]+$/),
          outcome: z.enum(["declined", "missed"]),
        }),
      )
      .output(z.object({ ok: z.literal(true) })),
    clear: oc.input(mainChatTarget).output(z.object({ ok: z.literal(true) })),
    answer: oc
      .input(
        chatTarget
          .safeExtend({
            ...answerFields,
            /** The chat a call is in; refused when the bot's chat for this person moved. */
            expectedThreadId: Id.optional(),
          })
          .refine(savesLogin, SAVES_LOGIN)
          .refine(answersOrDismisses, ANSWERS_OR_DISMISSES),
      )
      .output(z.object({ ok: z.literal(true) })),
    /** Answers a tool's question card while its call waits; only the run's own user may. */
    answerToolQuestion: oc
      .input(
        chatTarget.safeExtend({
          messageId: Id,
          action: z.enum(["accept", "decline"]),
          values: z
            .record(z.string().max(64), ToolQuestionValueSchema)
            .refine((values) => Object.keys(values).length <= TOOL_QUESTION_FIELDS_MAX)
            .optional(),
        }),
      )
      .output(z.object({ ok: z.literal(true) })),
    /** `unreadAfterSeq`: the seq read up to before this call, null when nothing was unread. */
    markRead: oc
      .input(
        chatTarget.safeExtend({
          // Highest sequence the client has actually rendered. Caps the advance so a cached
          // transcript cannot acknowledge unseen messages (rakazo#8449); omitted reads to latest.
          displayedSeq: z.number().int().nonnegative().optional(),
        }),
      )
      .output(
        z.object({
          ok: z.literal(true),
          unreadAfterSeq: z.number().int().nullable(),
          unread: z.boolean().optional(),
        }),
      ),
    /** With `messageId`, the chat reads as unread from that message: the next open puts New above it. */
    markUnread: oc
      .input(chatTarget.and(z.object({ messageId: Id.optional() })))
      .output(z.object({ ok: z.literal(true) })),
    /** Hides the chat from the caller's list until `until`; null wakes it now. */
    snooze: oc
      .input(mainChatTarget.and(z.object({ until: z.iso.datetime({ offset: true }).nullable() })))
      .output(z.object({ ok: z.literal(true) })),
  },
  notifications: {
    /**
     * Run alerts for the signed-in user's chats in this space, live while connected. `roster`
     * says `spaces.list` may have changed, `computerUpdates` that `computer.updates` may have,
     * `runs` that `runs.list` and `routines.history` may have, `routines` that `routines.list`
     * may have, and `organizations` that `organizations.list` and `organizations.members.list`
     * may have; each is sent once when the stream opens.
     */
    subscribe: oc.input(z.object({ desktopAlerts: z.literal(true).optional() }).optional()).output(
      eventIterator(
        z.object({
          type: z.enum([
            "alert",
            "roster",
            ...SpaceChangeKind.options,
            "organizations",
            "heartbeat",
          ]),
          alert: ChatAlertSchema.optional(),
          /** Only chat events contributed to this roster signal. */
          chatOnly: z.literal(true).optional(),
        }),
      ),
    ),
    subscribeCalls: oc.output(
      eventIterator(
        z.object({
          type: z.enum(["incoming.calls", "heartbeat"]),
          payload: z.object({ calls: z.array(IncomingBotCallSchema) }).optional(),
        }),
      ),
    ),
    declineIncomingCall: oc
      .input(z.object({ callId: z.string().uuid() }))
      .output(z.object({ ok: z.literal(true) })),
    registerCallPush: oc
      .input(
        z
          .object({
            deviceId: z.string().uuid(),
            platform: z.enum(["ios", "android"]),
            expoToken: z.string().min(8).max(512).regex(/^\S+$/).optional(),
            voipToken: z
              .string()
              .regex(/^[a-fA-F0-9]{64,200}$/)
              .optional(),
            voipAppId: z
              .string()
              .max(255)
              .regex(/^[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/)
              .optional(),
          })
          .refine((value) =>
            Boolean(value.expoToken || (value.platform === "ios" && value.voipToken)),
          )
          .refine(
            (value) => !value.voipAppId || (value.platform === "ios" && Boolean(value.voipToken)),
          ),
      )
      .output(z.object({ ok: z.literal(true) })),
    registerPush: oc
      // No whitespace: the token store keeps the registering session on the next line.
      .input(
        z.object({
          token: z.string().min(8).max(512).regex(/^\S+$/),
          presentation: z.literal("android_sender").optional(),
        }),
      )
      .output(z.object({ ok: z.literal(true) })),
    unregisterPush: oc.output(z.object({ ok: z.literal(true) })),
    /**
     * Keeps this phone's live status card of the user's bots at work up to date. `following` is
     * false when the server cannot update the card or no bot is at work, so the app ends it.
     * Omit `token` to check server support before creating a card; this does not follow work.
     */
    followWorkActivity: oc
      .input(
        z.object({
          token: z
            .string()
            .regex(/^[a-fA-F0-9]{64,512}$/)
            .optional(),
        }),
      )
      .output(z.object({ following: z.boolean() })),
    /** The desktop app's token for notifications while it is closed. NOT_FOUND when the server
     * cannot send them. */
    registerDesktopPush: oc
      .input(z.object({ token: z.string().regex(/^[a-fA-F0-9]{64,200}$/) }))
      .output(z.object({ ok: z.literal(true) })),
    /**
     * Lets the server start this phone's live status card when the user's bots get to work from
     * another device. `token` is the phone's token for starting cards, again whenever it changes.
     */
    registerWorkActivityStarts: oc
      .input(z.object({ token: z.string().regex(/^[a-fA-F0-9]{64,512}$/) }))
      .output(z.object({ ok: z.literal(true) })),
  },
  search: {
    query: oc
      .input(z.object({ q: z.string().max(SEARCH_QUERY_MAX_LENGTH) }))
      .output(SearchQueryOutputSchema),
  },
  links: {
    /**
     * The site icon for a link's origin as a small data URL, resolved and cached by the server.
     * `retry` means the server was too busy to look; the origin may still have an icon.
     */
    favicon: oc
      // The longest origin: a scheme, a 253-character host name and a port.
      .input(z.object({ origin: z.string().max("https://".length + 253 + ":65535".length) }))
      .output(z.object({ icon: z.string().nullable(), retry: z.boolean().optional() })),
  },
  externalConversations: {
    updatePolicy: oc
      .input(UpdateExternalConversationPolicyInput)
      .output(ExternalConversationPolicySchema),
    /** The bots this conversation can answer as; empty when it cannot change bot. */
    botChoices: oc
      .input(externalConversationTarget)
      .output(z.array(z.object({ id: Id, name: z.string() }))),
    /** What the conversation's runs wait on its linking member for; only that member may read it. */
    asks: oc.input(externalConversationTarget).output(ExternalConversationAsksSchema),
    answer: oc
      .input(
        externalConversationTarget
          .extend(answerFields)
          .refine(savesLogin, SAVES_LOGIN)
          .refine(answersOrDismisses, ANSWERS_OR_DISMISSES),
      )
      .output(z.object({ ok: z.literal(true) })),
  },
};
