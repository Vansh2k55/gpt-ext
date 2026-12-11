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
- **Safe jumps:** a click jumps only to a message the extension can still find on the page. It never guesses, and it never scrolls the chat by itself to load history.

## If the markers stop appearing
1. Click the extension's icon in the toolbar (it may be under the puzzle-piece menu).
2. Check the status window:
   - **"NOT running on this tab":** refresh the tab with Ctrl+Shift+R.
   - **"Running, but found 0 prompts":** ChatGPT has changed its markup. The `pageAttributes` list in the window shows which labels the page uses now. Add the right one to `userMessage` in `selectors.js`.
   - **Previews wrong or missing:** the `promptsWithoutText` section shows where ChatGPT put the text of those messages. Update `userText` in `selectors.js` to match.
