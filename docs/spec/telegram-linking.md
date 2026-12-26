# Telegram linking (as-built)

Anybody can find a Telegram bot and write to it, so writing to the bot must not give any rights. The bot obeys one
private chat: the one that proved it can see Kalio's settings.

| State | What a chat can do | Settings → Telegram shows |
|---|---|---|
| Bot connected, not linked | Send `/register <code>` or `/start <code>`. Anything else in a private chat gets one line on how to link (at most one such reply every 3 seconds) | the code and a `t.me/<bot>?start=<code>` link |
| Linked | The linked chat: `/status`, `/stop`, `/approve`, `/cancel`, replies. Every other chat gets no answer | "Chat: linked" |
| Disconnected | nothing | the token field |

- The code has 10 characters from a 31-character alphabet without look-alikes, comes from `node:crypto`, is compared in
  constant time, lives only in memory and works once. A new one is made when a bot connects, when Kalio starts without
  a linked chat, and when saving a link fails (`telegram-link-code.ts`).
- Groups and channels cannot be linked: every member would get the owner's rights.
- To move the bot to another chat: disconnect and connect it again. Connecting always starts unlinked.
- The link is stored as `relay.telegram.linked_chat_id`. The older `relay.telegram.chat_id` came from a version where any
  chat could register, so it is never trusted: at the first start that chat gets one message asking to link again, and
  the key is deleted.
