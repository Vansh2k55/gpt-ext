# ChatGPT Prompt Navigator

A Chrome extension (Manifest V3) that adds a slim column of markers on the right edge of a ChatGPT conversation, one for each of your prompts. Hover a marker to preview the prompt, or click it to jump to that message.

It runs entirely in your browser: no backend, no network requests, no analytics. It only runs on `https://chatgpt.com/*`.

## Files
- `manifest.json`: the extension manifest. It runs only on chatgpt.com and asks for no permissions.
- `selectors.js`: every ChatGPT-specific DOM selector, in one place. Edit this file when ChatGPT changes its markup.
- `content.js`: the navigator. It finds your prompts, draws the markers, handles hover previews and jumps, and highlights the prompt you're reading.
- `navigator.css`: the navigator's styles (white lines in dark mode, dark gray in light mode).
- `popup.html`, `popup.js`: a status window that opens from the toolbar icon. It shows whether the extension is running on the tab and how many prompts it found.

## Install
1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select this folder.
4. Open or reload a conversation on https://chatgpt.com.

After you change any file, click the reload icon on the extension's card, then refresh the ChatGPT tab with Ctrl+Shift+R.

## How it behaves
- **Your prompts only:** it shows one marker per prompt of yours, in chronological order, and never marks assistant replies.
- **Separate markers:** prompts with identical text still get their own markers, because each marker is tied to that message's unique id.
- **Updates:** the markers update when you send a prompt, switch conversations, or scroll up and older messages load.
- **Long chats:** in chats with many prompts, the column scrolls on its own.
- **Safe jumps:** a click jumps only to a message the extension can still find on the page. It never guesses, and it never scrolls the chat by itself to load history. If a prompt isn't loaded right now, the preview box says so instead of doing nothing.

## How clicks work
ChatGPT has its own page-wide click handling, which could swallow clicks on the markers. Hover previews still worked, but clicking did nothing. To prevent this:
- **Catching clicks first:** the content script runs at `document_start`, so its click listener is registered before ChatGPT's. It listens on `window` in the capture phase, and clicks on the navigator never reach ChatGPT's code.
- **Scrolling:** a jump uses `scrollIntoView`, with room left for ChatGPT's header, so it works whichever part of the page actually scrolls.
- **Holding the position:** for about a second after a jump, the extension re-aligns the message if ChatGPT moves the view. ChatGPT can snap the chat back to the bottom or re-measure messages it loads lazily. If you scroll yourself during that second, it stops and leaves the page alone.

## Troubleshooting
1. Click the extension's icon in the toolbar (it may be under the puzzle-piece menu).
2. Check the status window:
   - **"NOT running on this tab":** refresh the tab with Ctrl+Shift+R.
   - **"Running, but found 0 prompts":** ChatGPT has changed its markup. The `pageAttributes` list in the window shows which labels the page uses now. Add the right one to `userMessage` in `selectors.js`.
   - **Previews wrong or missing:** the `promptsWithoutText` section shows where ChatGPT put the text of those messages. Update `userText` in `selectors.js` to match.
   - **Clicking a marker doesn't jump:** click the marker once, then open the status window. The `lastClick` section shows whether the click registered, whether the message was found, and how far the page moved after the jump (`offsetBefore`, `offsetAfter`, `offsetAt…ms`). `scroller` shows which part of the page the extension is scrolling.
