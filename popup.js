// Asks the content script in the current tab for its status. Local only.
const summary = document.getElementById('summary');
const details = document.getElementById('details');

function show(text, cls, info) {
  summary.textContent = text;
  summary.className = 'big ' + cls;
  details.textContent = info ? JSON.stringify(info, null, 1) : '';
}

chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
  chrome.tabs.sendMessage(tab.id, { type: 'cpn-status' }, (info) => {
    if (chrome.runtime.lastError || !info) {
      show('NOT running on this tab. Open a chatgpt.com chat and press Ctrl+Shift+R, then click this icon again.', 'bad',
        { error: chrome.runtime.lastError && chrome.runtime.lastError.message });
      return;
    }
    if (info.prompts > 0 && info.navShown) show(`Running. Found ${info.prompts} prompt(s).`, 'ok', info);
    else show(`Running, but found ${info.prompts} prompts.`, 'bad', info);
  });
});
