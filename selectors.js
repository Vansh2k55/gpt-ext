/*
 * ChatGPT-specific DOM hooks, kept in one place.
 * If ChatGPT changes its markup and the navigator stops finding your prompts,
 * update the values here (inspect a message of yours in DevTools), then click
 * the reload icon on the extension card in chrome://extensions and refresh the tab.
 *
 * Lists are tried in order; the first entry that matches anything on the page wins.
 * Open DevTools > Console on chatgpt.com and look for "[Prompt Navigator]" lines
 * to see which selector matched and how many prompts were found.
 */
window.CPN_SELECTORS = {
  // Each of YOUR messages (never assistant replies).
  userMessage: [
    '[data-conversation-role="user"]',             // signed-in ChatGPT (Dec 2026)
    '[data-message-role="user"]',                  // signed-out ChatGPT (Dec 2026)
    '[data-message-author-role="user"]',          // older ChatGPT
    '[data-turn="user"]',                          // newer turn wrapper
    'article[data-testid^="conversation-turn-"]:has(h5.sr-only, h6.sr-only):not(:has([data-message-author-role="assistant"]))'
  ],

  // Attributes holding a stable, unique id for a message, tried in order. Each
  // may sit on the message element, inside it, or on an ancestor. If an
  // attribute turns out not to be unique, the extension notices and falls back.
  messageIdAttr: [
    'data-message-id',
    'data-dil-message-id',
    'data-turn-key',
    'data-content-search-turn-key'
  ],

  // Fallback: an attribute on the message element ITSELF holding its unique id
  // (current ChatGPT puts the message UUID in the plain id attribute).
  ownIdAttr: 'id',

  // Where conversation messages live. If nothing is found inside it, the whole
  // document is searched instead.
  conversationRoot: 'main',

  // The element(s) inside a user message that contain the typed text.
  // Tried in order; falls back to the whole message's text if none match.
  userText: [
    '[data-markdown-text-tone="user-message"]',
    '[data-user-message-bubble]',
    '[data-user-message-copy]',
    '.whitespace-pre-wrap'
  ],

  // Parts of a message that are not your prompt text (hidden screen-reader
  // labels like "You said:", buttons, icons). Ignored when reading the text.
  nonTextParts: '.sr-only, h1, h2, h3, h4, h5, h6, button, svg, style, script, [aria-hidden="true"], ' +
    '[data-markdown-text-style="assistant-message"], [data-message-author-role="assistant"], [data-message-role="assistant"]',

  // The block that wraps one whole turn. When a match above is only a small
  // label (signed-in ChatGPT marks a hidden "You said:" heading), the
  // navigator uses the nearest of these that contains just that one message.
  turnContainer: '[data-turn-key], [data-virtualized-turn], [data-testid^="conversation-turn-"], article',

  // Screen-reader prefixes ChatGPT puts before message text; stripped from previews.
  textPrefixPattern: /^\s*(You said|You)\s*:\s*/i,

  // If all that's left is a label like this, there is no real text to preview.
  labelOnlyPattern: /^(You|You said|You said:)$/i,

  // The visible bubble of a user message (briefly highlighted after a jump).
  userBubble: '[data-user-message-bubble], .user-message-bubble-color, [class*="rounded-3xl"]',

  image: 'img',
  attachment: '[data-testid*="file"], [data-testid*="attachment"]'
};
