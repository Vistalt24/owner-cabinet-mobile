/**
 * Service worker Кабинета владельца — офлайн-оболочка для статических
 * файлов + push-уведомления о запросах владельцу. НЕ управляет данными:
 * /api/* никогда не кэшируется здесь и не подменяется этим файлом —
 * реальность данных решает app.js (демо-режим / fallback), а не service
 * worker.
 *
 * Правила безопасности этой версии:
 * - обрабатываются только GET-запросы для кэша статики;
 * - обрабатываются только запросы к тому же origin (никаких внешних адресов);
 * - /api/* всегда идёт напрямую в сеть, без кэширования;
 * - push payload нигде не кэшируется, используется только для показа
 *   уведомления и сразу отбрасывается;
 * - никаких токенов в payload, никакого управления Claude.
 */

const CACHE_NAME = "communicator-dashboard-v11";

// Пути указаны относительно scope service worker'а (без ведущего "/"),
// чтобы работать и в корне домена, и в подпапке при будущем размещении.
const STATIC_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./manifest.webmanifest",
  "./favicon.ico",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-192.png",
  "./icons/icon-maskable-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;

  // Только GET — POST/PUT/DELETE (если появятся в будущем) не трогаем.
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Никогда не перехватываем чужой origin — сюда попадает и внешний
  // owner-cabinet-api.leshchynskyy.chatgpt.site (данные владельца никогда
  // не должны оседать в статическом кэше этого service worker'а).
  if (url.origin !== self.location.origin) return;

  // /api/* — всегда только сеть. Ничего не кэшируем и не подменяем,
  // чтобы никогда не выдать устаревшие данные за текущие.
  if (url.pathname.indexOf("/api/") !== -1) return;

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;

      return fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const responseCopy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, responseCopy));
          }
          return response;
        })
        .catch(() => {
          // Офлайн и не было в кэше: для навигации отдаём оболочку кабинета,
          // а не ошибку браузера. Данные внутри неё app.js загрузит только после успешной авторизации владельца.
          if (request.mode === "navigate") {
            return caches.match("./index.html");
          }
          return undefined;
        });
    })
  );
});

/* =========================================================
   PUSH-УВЕДОМЛЕНИЯ
   ========================================================= */

/**
 * Ожидаемый payload (см. PUSH_API_SPEC.md):
 *   { type: "OWNER_REQUEST", request_id, title, body, url }
 * Ничего из payload не сохраняется дольше обработки одного события —
 * push message не кладётся ни в caches, ни в IndexedDB.
 */
self.addEventListener("push", (event) => {
  let data;
  try {
    data = event.data ? event.data.json() : null;
  } catch {
    data = null;
  }
  if (!data || data.type !== "OWNER_REQUEST" || !data.request_id) return;

  const title = data.title || "Кабинет владельца";
  const body = data.body || "Новый запрос требует решения.";
  const url = data.url || `./index.html?owner=1&request_id=${encodeURIComponent(data.request_id)}`;

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag: `owner-request-${data.request_id}`,
      renotify: false,
      icon: "./icons/icon-192.png",
      badge: "./icons/icon-192.png",
      data: { url },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  const targetUrl = (event.notification.data && event.notification.data.url) || "./index.html";
  event.notification.close();

  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((windowClients) => {
      const scopeUrl = new URL(targetUrl, self.location.href).href;

      for (const client of windowClients) {
        // Кабинет уже открыт — фокусируем существующее окно и ведём его
        // на конкретный запрос вместо открытия нового.
        if ("focus" in client) {
          client.focus();
          if ("navigate" in client) client.navigate(scopeUrl).catch(() => {});
          return;
        }
      }
      if (clients.openWindow) return clients.openWindow(scopeUrl);
    })
  );
});

/**
 * Браузер сам инициирует это событие, когда текущая push-подписка
 * стала недействительной (истёк ключ и т.п.) — здесь только пересоздаём
 * подписку тем же applicationServerKey. У service worker'а нет доступа
 * к OWNER_TOKEN (он живёт в sessionStorage страницы), поэтому отправка
 * новой подписки на сервер происходит не отсюда: app.js при следующей
 * загрузке страницы сверяет текущую подписку браузера с уже сохранённой
 * на сервере и переотправляет её при расхождении (идемпотентно, по
 * уникальному endpoint — см. PUSH_API_SPEC.md).
 */
self.addEventListener("pushsubscriptionchange", (event) => {
  const oldKey = event.oldSubscription && event.oldSubscription.options
    ? event.oldSubscription.options.applicationServerKey
    : null;
  if (!oldKey) return;

  event.waitUntil(
    self.registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: oldKey,
    }).catch(() => {
      // Не удалось пересоздать автоматически — app.js обнаружит
      // отсутствие подписки при следующем открытии и предложит
      // владельцу подключить уведомления заново.
    })
  );
});

