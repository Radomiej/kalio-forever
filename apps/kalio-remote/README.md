# Kalio Remote

A standalone React, TypeScript, Vite, and Capacitor Android supervision client. It pairs directly with a Kalio relay; there is no account service.

## Run
- `npm install`
- `npm run dev` for the browser client
- `npm run build`
- `npx cap add android` once, then `npm run android:sync` and `npm run android:open`

## Pairing and credentials
Enter a relay URL and one-use pairing code. Pairing is a POST to `/v1/pair`. Android saves the host list, local aliases, and device credentials in an app-private file encrypted with AES-GCM using an Android Keystore key. Reopening the app restores the list and reconnects using the saved device credentials. Browser pairing lasts until reload and never writes credentials to browser storage. The menu lists paired computers and includes **Reconnect**, **Rename computer** and **Remove computer**. Removing also asks the relay to delete this device's access; when the relay is not reachable, the app says that the old access stays valid there. Clearing app data or uninstalling requires pairing again.

Relay URLs must use HTTPS/WSS except loopback addresses used for local development. WebSocket authentication is sent as the first JSON frame and never in a URL or header.

## Add a Kalio host

1. Use a Kalio build with `RemoteRelayModule`. Set `KALIO_REMOTE_RELAY_ENABLED=true` (`1` is also accepted), choose a distinct `KALIO_REMOTE_RELAY_INSTANCE_ID`, generate a high-entropy `KALIO_REMOTE_RELAY_TOKEN`, and set `KALIO_REMOTE_RELAY_URL` to `wss://kalio-remote.nekko.software/v1/agent/<instance-id>`. Use a private env file or secret store. Without `KALIO_REMOTE_RELAY_INSTANCE_NAME`, the host reports its computer name.
2. Add that instance ID and the SHA-256 hex digest of its token to the Relay's `KALIO_RELAY_AGENTS_JSON`. Preserve all existing entries, then recreate the Relay service. Restart the host with its new env. The Relay never needs the raw host token in its config.
3. On the host, call `POST /api/remote-relay/pairing` on loopback with the host's `KALIO_CONTROL_PLANE_TOKEN` in the bearer header. Paste the code into **Menu → Pair a computer** on Android with the HTTPS Relay address. The one-use code expires after two minutes. Pair each host separately.
4. Check the host name and online status in the menu. To change only the label on your phone, select the host and choose **Rename computer**.

This deployment uses TLS through Cloudflare. The Relay can read message contents, so use only test data on the public QA stack until end-to-end payload encryption is implemented. The Android vault protects data at rest on the phone and does not change that transport boundary.

## New chat
**New chat** on the Chats screen opens a compose sheet with the same choices as the local New Chat screen: Chat or Workflow mode, Persona (chat) or Workflow, Project, Provider and model, and the message. Options come from the connected Kalio (`session.createOptions`) and the defaults match the web; a persona's recommended provider is preselected. On send, Kalio creates the session and the app opens its thread, which streams like any other. The button is disabled with an explanation while the instance is offline, the message is limited to 8 KiB, and Kalio allows 6 new chats per device per minute; failures show as a message in the sheet and a notice. Prompts run through Kalio's normal pipeline, so tool confirmations still appear under **Approvals**.

## Follow-up messages
An open thread has a composer at the bottom (textarea plus **Send**). It calls `RelayClient.sendMessage` (`session.message`): the text is trimmed, must be non-empty and at most 8 KiB UTF-8, and the control is disabled with a hint while the instance is offline, in demo mode or while a send is in flight. On `session.message.accepted` the input clears; on `session.rejected` (or a timeout) the reason shows inline and the text is kept. The user message and the assistant reply arrive through the normal session watch refresh, not through the send reply. Kalio allows 20 follow-ups per device per minute, and a message sent during a running turn queues behind it like on the web.

## Interface
Dark, light and high contrast themes use the same colours as Kalio web (`src/ui/tokens.css`, checked against the web file by `tokens.test.ts`); only the theme choice is kept in browser storage. Replies render as Markdown without raw HTML; remote pictures are shown as text because loading them would reveal that the chat was opened. While Kalio is offline, the open chat and list stay readable as last known state and all commands are disabled. Back (browser or Android) closes the open sheet, graph or chat before it leaves the app.

The client pings the relay every 20 seconds, replaces a connection that is silent for 45 seconds, checks at once when the app returns to the foreground, and waits 1.5 to 30 seconds between reconnect attempts.

## Safety
This app does not edit sessions or execution graphs and cannot run tools directly. Approval decisions are single, explicit actions with the displayed arguments, revision, and digest. A request only displays as settled after the relay reports an authoritative approval result. Stale or offline snapshots disable decisions. The only commands besides decisions are starting a new chat and sending a follow-up message in an open thread; there is no editing, deletion, always-allow, or bulk approval control.

A clearly labeled local preview fixture is available to inspect the interface. It does not make network calls or approve anything.
