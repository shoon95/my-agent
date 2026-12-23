# Phone calls

A bot can phone a business for its user, such as a bank's support line, and handle the call itself: it navigates the phone menu, waits on hold, talks to the person who answers and reports back. Every call needs the user's approval, each time. The call appears in the thread as a live card with its status and transcript. While the call runs, the user can message the AI on the call from the card, for example to answer its questions. When the call ends, the bot reads the result and continues in the thread.

The bot opens each call by saying it is an AI assistant calling on behalf of the user and that the call is transcribed. It only shares the facts the user approved with the call.

The spoken conversation uses the user's own voice connection, which must support realtime speech (OpenAI first). Calls to the user's number get a short spoken message and the line hangs up.

## Configure a deployment

Set the same telephony configuration on the API and worker.

| Setting                      | Value                                                                  |
| ---------------------------- | ---------------------------------------------------------------------- |
| `TELEPHONY_PROVIDER`         | Use `twilio` for Twilio. Leave empty to turn phone calls off.          |
| `TELEPHONY_ACCOUNT_ID`       | Twilio Account SID (`AC...`).                                          |
| `TELEPHONY_API_KEY`          | Twilio API Key SID (`SK...`).                                          |
| `TELEPHONY_API_SECRET`       | That API key's secret.                                                 |
| `TELEPHONY_WEBHOOK_SECRET`   | The account's Auth Token. Rakazo uses it to check Twilio's signatures. |
| `TELEPHONY_COUNTRIES`        | Where bots may call: `US,CA` (default), `KR` or `US,CA,KR`.            |
| `TELEPHONY_SPACE_IDS`        | Use `*` for every Space or list Space IDs. Leave empty for no access.  |
| `TELEPHONY_MAX_NUMBERS`      | Most numbers the deployment may own at once. Defaults to `50`.         |
| `TELEPHONY_DAILY_CALLS`      | Calls each user may place in any 24 hours. Defaults to `10`.           |
| `TELEPHONY_MAX_CALL_MINUTES` | Longest a call may last. Defaults to `60`.                             |

Separate Space IDs with commas. App-wide access includes Spaces created after deployment.

With calls set up, the API and worker do not start when `TELEPHONY_COUNTRIES` names a country Rakazo cannot call. The US and Canada share one numbering plan, so list them together.

Twilio must reach the API at a public HTTPS and WSS origin: the API's public address, or the public ingress address when one is set (see [Webhooks on a private network](./self-host-webhooks.md)). Rakazo gives Twilio these routes itself, so there is nothing to configure in the Twilio Console for them:

| Route                           | Used for                                                            |
| ------------------------------- | ------------------------------------------------------------------- |
| `POST /api/phone-calls/events`  | Call status updates. Rejected unless Twilio's signature checks out. |
| `POST /api/phone-calls/inbound` | Answers calls to the deployment's numbers.                          |
| `WS /api/phone-calls/media`     | The call's audio. Each call carries its own secret token.           |

### Set up Twilio

1. Create a Twilio account and upgrade it. Trial accounts can only call numbers you have verified.
2. Copy the Account SID and Auth Token from the Console.
3. Create a Standard API key and copy its SID and secret.
4. Under Voice geographic permissions, allow only the countries in `TELEPHONY_COUNTRIES`: the United States and Canada by default. This is the operator's backstop against calls to expensive destinations, whatever Rakazo allows.

Rakazo buys each user a US number of their own when their first call is approved, and the operator's account pays for it: about $1.15 a month per number, plus Twilio's per-minute call charges. Release numbers you no longer need from the Twilio Console.

## Call South Korea

Set up Twilio as above, then:

1. In Twilio, allow South Korea under Voice geographic permissions and check its per-minute price. These are international calls, and the operator's account pays for them.
2. Set `TELEPHONY_COUNTRIES` to `KR`, or to `US,CA,KR` to keep calling the US and Canada, on the API and worker.
3. Have a bot call a line you control, such as your office, to check that it connects and how the caller shows up. Calls come from the user's US number, so they arrive as international calls and some people may not answer.

A South Korean caller ID is not supported: Rakazo buys US numbers only. Twilio sells South Korean local numbers to registered businesses, against documents such as a business registration certificate.

| Bots can call                              | Always refused                                     |
| ------------------------------------------ | -------------------------------------------------- |
| Area code numbers (`02`, `031` to `064`)   | `112`, `119` and other short numbers               |
| Mobile `010` and internet `070` numbers    | `060` premium-rate, `030`, `050` and `080` numbers |
| Nationwide business numbers such as `1588` | Collect call services such as `1541` and `1677`    |
|                                            | Numbers after an international or carrier prefix   |

- Nationwide numbers may not connect from abroad. The approval card says so, and when one does not connect the bot is told to look for the business's area code number.
- A number written the way it is dialed in South Korea, such as `02-2000-0000`, is read as South Korean. When the US and Canada are allowed too, their numbers need `+1`; the bot asks about a number that could belong to either.
- The bot speaks Korean unless the user asks for another language. It says first that it is an AI and that the call is transcribed, and hangs up when the other person does not want that.

## Limits

- The deployment owns at most `TELEPHONY_MAX_NUMBERS` numbers. Once it reaches that, users without a number cannot place calls.
- Each user can place `TELEPHONY_DAILY_CALLS` calls in any 24 hours.
- Twilio hangs up any call after `TELEPHONY_MAX_CALL_MINUTES`, even if Rakazo has stopped.

Calls move to another API process when one restarts. With a single API process, a restart ends any live call.

These guard against a runaway bot, not against a determined user: deleting a chat also deletes its calls, so they no longer count toward the daily limit. For a hard spending ceiling, set usage triggers or a balance limit in your Twilio account.

## Privacy

Rakazo does not record call audio. Audio passes through the API to the user's voice connection while the call runs. The transcript is kept with the call and shown in its thread; the bot reads it when the call ends.

## Test without placing a real call

Set `TELEPHONY_PROVIDER=emulator` in a development process. The emulator buys numbers and answers calls in memory, and speaks the same media socket format as Twilio, so tests can play both ends of a call. It opens no media socket of its own, so no call agent speaks unless a test connects one. It refuses to start when `NODE_ENV=production`.
