// phone-sw.js — 📱 the phone app's service worker (served as /sw.js by phone-main.js): shows the push notifications
// the PC sends (phone-push.js, encrypted end to end) and opens the app on a tap. It caches nothing.
/* eslint-env serviceworker */
'use strict';
self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()); });
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { body: e.data ? e.data.text() : '' }; }
  const url = typeof d.url === 'string' && d.url.charAt(0) === '/' ? d.url : '/';
  e.waitUntil(self.registration.showNotification(String(d.title || 'AutoInjector').slice(0, 120), {
    body: String(d.body || '').slice(0, 400), tag: d.tag || undefined, renotify: !!d.tag, icon: '/icon.svg', badge: '/icon.svg', data: { url },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) {
      if (new URL(c.url).origin === self.location.origin && 'focus' in c) { try { c.postMessage({ type: 'open', url }); } catch (_) { /* old browser */ } return c.focus(); }
    }
    return self.clients.openWindow(url);
  }));
});
