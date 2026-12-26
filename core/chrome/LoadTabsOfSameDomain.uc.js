// ==UserScript==
// @name            Load tabs of same domain
// @description     Wake unloaded tabs in the same predicted Firefox process group across all windows.
// @include         main
// @shutdown        win.LoadTabsOfSameDomain?.dispose();
// ==/UserScript==

(() => {
  'use strict';

  window.LoadTabsOfSameDomain?.dispose();
  const popup = document.getElementById('tabContextMenu');
  const item = document.createXULElement('menuitem');
  item.id = 'context_loadTabsOfSameDomain';
  item.setAttribute('label', 'Load tabs of same domain');

  function remoteType(tab, win) {
    // Firefox 157 Tabbrowser.sys.mjs: #createLazyBrowser's remoteType getter uses this predictor.
    try {
      return ChromeUtils.predictRemoteTypeForURI(tab.linkedBrowser.currentURI.spec, {
        window: win,
        userContextId: tab.userContextId,
      });
    } catch (error) {
      Cu.reportError(error);
    }
  }

  function* matchingTabs() {
    const reference = TabContextMenu.contextTab;
    if (!reference || reference.closing) return;
    const type = remoteType(reference, window);
    if (type === undefined) return;
    for (const win of Services.wm.getEnumerator('navigator:browser')) {
      if (win.closed || !win.gBrowser) continue;
      for (const tab of win.gBrowser.tabs) {
        if (!tab.closing && !tab.linkedBrowser?.isConnected && remoteType(tab, win) === type)
          yield tab;
      }
    }
  }

  function onPopupShowing(event) {
    if (event.target === popup) item.disabled = matchingTabs().next().done;
  }

  item.addEventListener('command', () => {
    for (const tab of [...matchingTabs()]) {
      try {
        // The lazy getter inserts the browser; SessionStore retains control of the restore queue and preferences.
        void tab.linkedBrowser.messageManager;
      } catch (error) {
        Cu.reportError(error);
      }
    }
  });
  popup.appendChild(item);
  // Bubble after Firefox's popup listener has set TabContextMenu.contextTab.
  document.addEventListener('popupshowing', onPopupShowing);
  window.LoadTabsOfSameDomain = {
    dispose() {
      document.removeEventListener('popupshowing', onPopupShowing);
      item.remove();
      delete window.LoadTabsOfSameDomain;
    },
  };
})();
