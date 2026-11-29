'use strict';
// The 📖 Akọwe tab's page (a sandboxed WebContentsView, akowe-view in main.js): the ONE thing it may ask
// AutoInjector for — 🎯 Reconnect an AI (akowe-reconnect.js). Two calls, nothing else; main.js checks that the
// caller really is Akọwe's own page and that the site is one of the three known AIs.
const { contextBridge, ipcRenderer } = require('electron');

const SITES = ['chatgpt', 'claude', 'gemini'];

contextBridge.exposeInMainWorld('autoInjectorHost', Object.freeze({
  version: 1,
  sites: () => ipcRenderer.invoke('akowe-host:status'),
  reconnect: (site, opts) => {
    const s = String(site || '');
    if (!SITES.includes(s)) return Promise.resolve({ ok: false, error: 'BAD_SITE' });
    return ipcRenderer.invoke('akowe-host:reconnect', { site: s, force: !!(opts && opts.force === true) });
  },
}));
