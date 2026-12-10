// How a link anywhere on the site opens the chat window, which is mounted once, in the root layout.
// An event and not a context: half of the links are in server components or outside the provider.

export const CHAT_OPEN = "hmw:chat-open";
export const CHAT_FORGET = "hmw:chat-forget";

/** Opens the window. `customer` says it was opened in the portal, by someone who is signed in. */
export function openChat(customer: boolean) {
  window.dispatchEvent(new CustomEvent(CHAT_OPEN, { detail: { customer } }));
}

/** Closes the window and drops the conversation: whoever signs out leaves nothing behind for the next one at this screen. */
export function forgetChat() {
  window.dispatchEvent(new Event(CHAT_FORGET));
}
