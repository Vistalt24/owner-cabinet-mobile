/**
 * Service worker Кабинета владельца — офлайн-оболочка для статических
 * файлов. НЕ управляет данными: /api/* никогда не кэшируется здесь и
 * не подменяется этим файлом — реальность данных решает app.js
 * (демо-режим / fallback), а не service worker.
 *
 * Правила безопасности этой версии:
 * - обрабатываются только GET-запросы;
 * - обрабатываются только запросы к тому же origin (никаких внешних адресов);
 * - /api/* всегда идёт напрямую в сеть, без кэширования;
 * - никаких push-подписок, никаких секретов, никакого управления Claude.
 */

const CACHE_NAME = "communicator-dashboard-v7";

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

