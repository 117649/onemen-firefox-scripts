// ==UserScript==
// @name            RestoreLoadedTabs
// @include         main
// @shutdown        win.RestoreLoadedTabs?.dispose();
// ==/UserScript==

(() => {
  'use strict';

  const MARKER = 'uc.restoreLoadedTabs.unloaded';
  const LOADED = '0';
  const UNLOADED = '1';

  window.RestoreLoadedTabs?.dispose();

  let disposed = false;
  let cleanup;

  const api = Object.freeze({
    dispose() {
      if (disposed) return;
      disposed = true;
      cleanup?.();
      if (window.RestoreLoadedTabs === api) delete window.RestoreLoadedTabs;
    },
  });

  window.RestoreLoadedTabs = api;

  function install() {
    if (disposed) return;

    const {gBrowser, SessionStore} = window;
    if (!gBrowser || !SessionStore || typeof gBrowser.createTabsForSessionRestore !== 'function') {
      throw new Error(
        'RestoreLoadedTabs: gBrowser or SessionStore is unavailable after DOMContentLoaded.'
      );
    }

    const originalDescriptor = Object.getOwnPropertyDescriptor(
      gBrowser,
      'createTabsForSessionRestore'
    );
    const originalCreateTabs = gBrowser.createTabsForSessionRestore;
    const autoRestoreTabs = new WeakMap();
    let TabStateCache;

    function storeCurrentState(tab) {
      try {
        if (!tab?.linkedBrowser) return;
        SessionStore.setCustomTabValue(
          tab,
          MARKER,
          tab.linkedBrowser.isConnected ? LOADED : UNLOADED
        );
      } catch (error) {
        Cu.reportError(error);
      }
    }

    function onTabStateChanged(event) {
      storeCurrentState(event.target);
    }

    function onTabRestoring(event) {
      const tab = event.target;
      const saved = autoRestoreTabs.get(tab);
      if (!autoRestoreTabs.delete(tab) || !tab.hasAttribute('pending')) return;
      const {
        searchMode,
        urlbarOverrideValue = saved.userTypedValue,
        urlbarOverrideLoadStarted = saved.userTypedClear,
      } = saved;
      const restoreOnDemand = Services.prefs.getBoolPref('browser.sessionstore.restore_on_demand');
      if (
        tab.pinned ?
          restoreOnDemand &&
          Services.prefs.getBoolPref('browser.sessionstore.restore_pinned_tabs_on_demand')
        : restoreOnDemand ||
          (tab.hidden && !Services.prefs.getBoolPref('browser.sessionstore.restore_hidden_tabs'))
      ) {
        if (!TabStateCache) {
          try {
            ({TabStateCache} = ChromeUtils.importESModule(
              'moz-src:///browser/components/sessionstore/TabStateCache.sys.mjs'
            ));
          } catch {
            ({TabStateCache} = ChromeUtils.importESModule(
              'resource:///modules/sessionstore/TabStateCache.sys.mjs'
            ));
          }
        }
        // Finish the native URL-bar state cleanup even if the script is disposed while this restore is in flight.
        const events = ['SSTabRestored', 'TabBrowserDiscarded', 'SSTabRestoring', 'TabClose'];
        function finishRestore(event) {
          for (const type of events) tab.removeEventListener(type, finishRestore);
          if (event?.type !== 'SSTabRestored') return;
          const browser = tab.linkedBrowser;
          const field = 'urlbarOverrideValue' in browser ? 'urlbarOverrideValue' : 'userTypedValue';
          TabStateCache.update(browser.permanentKey, {
            searchMode: null,
            urlbarOverrideValue: null,
            urlbarOverrideLoadStarted: null,
            userTypedValue: null,
            userTypedClear: null,
          });
          if (browser[field] != null) return;
          if (searchMode) window.gURLBar.setSearchMode(searchMode, browser);
          if (searchMode || (urlbarOverrideValue && !urlbarOverrideLoadStarted)) {
            browser[field] = urlbarOverrideValue;
            if (tab.selected) window.gURLBar.setURI();
          }
        }
        for (const type of events) tab.addEventListener(type, finishRestore);
        try {
          tab.linkedBrowser.reload();
        } catch (error) {
          finishRestore();
          throw error;
        }
      }
    }

    function onWindowClosing() {
      for (const tab of gBrowser.tabs) storeCurrentState(tab);
    }

    function createTabsForSessionRestore(...args) {
      const tabDataList = args[2];
      if (disposed || !Array.isArray(tabDataList)) return originalCreateTabs.apply(this, args);

      if (!args[0] && tabDataList.some(tabData => tabData.extData?.[MARKER] === UNLOADED))
        args[0] = true;
      const tabs = originalCreateTabs.apply(this, args);

      for (let index = 0; index < tabs.length; index++) {
        const tab = tabs[index];
        if (!tab) continue;

        try {
          const data = tabDataList[index] ?? {};
          if (data.extData?.[MARKER] === UNLOADED) continue;
          autoRestoreTabs.set(tab, data);
          if (!tab.linkedBrowser.isConnected)
            (this.insertBrowser ?? this._insertBrowser).call(this, tab);
        } catch (error) {
          autoRestoreTabs.delete(tab);
          Cu.reportError(error);
        }
      }

      return tabs;
    }

    const stateEvents = ['TabBrowserDiscarded', 'TabBrowserInserted', 'SSTabRestored'];
    for (const type of stateEvents) gBrowser.tabContainer.addEventListener(type, onTabStateChanged);
    gBrowser.tabContainer.addEventListener('SSTabRestoring', onTabRestoring);
    window.addEventListener('SSWindowClosing', onWindowClosing);
    gBrowser.createTabsForSessionRestore = createTabsForSessionRestore;
    if (window.document.documentElement.hasAttribute('sessionrestored')) onWindowClosing();

    cleanup = () => {
      for (const type of stateEvents)
        gBrowser.tabContainer.removeEventListener(type, onTabStateChanged);
      gBrowser.tabContainer.removeEventListener('SSTabRestoring', onTabRestoring);
      window.removeEventListener('SSWindowClosing', onWindowClosing);
      if (gBrowser.createTabsForSessionRestore === createTabsForSessionRestore) {
        if (originalDescriptor)
          Object.defineProperty(gBrowser, 'createTabsForSessionRestore', originalDescriptor);
        else delete gBrowser.createTabsForSessionRestore;
      }
    };
  }

  if (window.gBrowser && window.SessionStore) install();
  else
    Promise.resolve()
      .then(install)
      .catch(error => Cu.reportError(error));
})();
