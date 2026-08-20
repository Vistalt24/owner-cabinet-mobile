/* =========================================================
   Кабинет владельца — логика приложения
   -----------------------------------------------------------
   Файл разбит на четыре части:
     1. ДАННЫЕ    — участники, справочники, демонстрационные данные.
                    Позже здесь появится обращение к реальному
                    API Коммуникатора вместо демо-генераторов.
     2. СОСТОЯНИЕ — текущее состояние экрана (фильтр даты и т.п.).
     3. РЕНДЕР    — функции отрисовки блоков интерфейса.
     4. ОБРАБОТЧИКИ И PWA — клики, обновление, офлайн, установка.
   ========================================================= */

/* =========================================================
   1. ДАННЫЕ
   ========================================================= */

/**
 * Три видимых участника. Коммуникатор — это Генерал, который управляет
 * всей работой и общается с владельцем, а не отдельная программа/машина.
 * Внутренние агенты, критики, тестировщики в Кабинете не показываются —
 * их вопросы сначала получает соответствующий Claude или Коммуникатор.
 */
const WORKSPACE_META = {
  communicator: { name: "Коммуникатор", genitive: "Коммуникатора", initial: "К", cssClass: "workspace-communicator" },
  steven: { name: "Стивен", genitive: "Стивена", initial: "С", cssClass: "workspace-steven" },
  oleg: { name: "Олег", genitive: "Олега", initial: "О", cssClass: "workspace-oleg" },
};

/** Короткий статус карточки участника: работает / ожидает / остановлен / завершил. */
const WORK_STATUS_META = {
  RUNNING: { label: "работает", cssClass: "work-status-running" },
  WAITING: { label: "ожидает", cssClass: "work-status-waiting" },
  STOPPED: { label: "остановлен", cssClass: "work-status-stopped" },
  DONE: { label: "завершил", cssClass: "work-status-done" },
};

/** Адрес локального read-only API. Тот же источник, что раздаёт кабинет. */
const API_DASHBOARD_URL = "/api/dashboard";
const API_TIMEOUT_MS = 2500;
const OWNER_CABINET_API_URL = "https://owner-cabinet-api.leshchynskyy.chatgpt.site/api";
const OWNER_TOKEN_SESSION_KEY = "communicator_owner_token";
const OWNER_LOGIN_QUERY_PARAM = "owner";

/**
 * Единственное место для ссылки на проект ChatGPT ("Коммуникатор").
 * Если значение когда-либо снова станет пустым, кнопка "Поговорить с
 * Коммуникатором" покажет объясняющее сообщение вместо перехода по
 * несуществующей ссылке (см. handleCommunicatorChatClick ниже).
 */
const COMMUNICATOR_CHAT_URL =
  "https://chatgpt.com/g/g-p-6a85d890fc048191bf952fc7fd2f065c-kommunikator/project";

/** Ключ localStorage: подсказку установки PWA один раз скрыли — больше не показывать. */
const INSTALL_HINT_DISMISSED_KEY = "communicator_install_hint_dismissed";

/** Сколько событий показывать сразу и сколько добавлять по кнопке «Показать ещё». */
const EVENTS_INITIAL_COUNT = 4;
const EVENTS_PAGE_SIZE = 4;

/** Вспомогательное: минуты назад от текущего момента (для демо-времени). */
function minutesAgo(min) {
  return new Date(Date.now() - min * 60 * 1000).toISOString();
}

/**
 * Демонстрационные карточки "Сейчас выполняется".
 * Полностью локальные данные — не приходят из /api/dashboard.
 */
function getDemoWorkspaces() {
  return [
    {
      id: "communicator",
      status: "RUNNING",
      line: "Разбирает запросы от Стивена и Олега и готовит решения для владельца",
    },
    {
      id: "steven",
      status: "STOPPED",
      // Ровно по требованию: без названия задачи, рекомендаций и объяснений.
      line: "Стивен достиг лимита. Работа остановлена.",
    },
    {
      id: "oleg",
      status: "RUNNING",
      line: "Подключает кнопку «Поговорить с Коммуникатором»",
    },
  ];
}

/**
 * Демонстрационные запросы владельцу. Ограничения "максимум два запроса"
 * больше нет — запросов может быть сколько угодно. Каждый относится ровно
 * к одному из трёх участников (communicator/steven/oleg). Остановка по
 * лимиту сюда НЕ попадает — Коммуникатор контролирует её самостоятельно,
 * без вопроса владельцу.
 */
function getDemoOwnerRequests() {
  return [
    {
      id: "req-steven-escalation",
      workspace: "steven",
      summary: "Клиент не ответил на два контрольных сообщения подряд — нужно решение.",
      detail:
        "Стивен зафиксировал отсутствие ответа клиента дважды подряд. Коммуникатор рекомендует немедленный звонок дежурного, но не принимает это решение самостоятельно.",
      status: "ASK",
      createdAt: minutesAgo(6),
    },
    {
      id: "req-oleg-clarify",
      workspace: "oleg",
      summary: "Как показывать несколько одновременно ожидающих решений владельца?",
      detail:
        "Коммуникатор предлагает использовать единую очередь запросов вместо отдельных вкладок по проектам.",
      status: "ASK",
      createdAt: minutesAgo(3),
    },
    {
      id: "req-communicator-priority",
      workspace: "communicator",
      summary: "Что приоритетнее сегодня: эскалация по клиенту Student или Кабинет владельца?",
      detail:
        "Коммуникатор может организовать параллельную работу обоих Claude, но хочет подтверждения приоритета от владельца перед этим.",
      status: "ASK",
      createdAt: minutesAgo(1),
    },
  ];
}

/**
 * Демонстрационные события. У каждого события есть автор (actor) — один
 * из трёх участников. События Коммуникатора обязательны наравне с
 * событиями Стивена и Олега — владелец должен видеть не только работу
 * Claude, но и что организовал, проверил или остановил Коммуникатор.
 */
function getDemoEvents() {
  return [
    { id: "e1", actor: "oleg", text: "Олег начал задачу «Подключить кнопку «Поговорить с Коммуникатором»»", time: minutesAgo(2) },
    { id: "e2", actor: "steven", text: "Стивен достиг лимита. Работа остановлена.", time: minutesAgo(6) },
    { id: "e3", actor: "communicator", text: "Коммуникатор передал запрос от Стивена на решение владельца", time: minutesAgo(6) },
    { id: "e4", actor: "communicator", text: "Коммуникатор передал вопрос от Олега на решение владельца", time: minutesAgo(3) },
    { id: "e5", actor: "communicator", text: "Коммуникатор запросил у владельца решение по приоритету задач", time: minutesAgo(1) },
    { id: "e6", actor: "communicator", text: "Коммуникатор принял результат по задаче «Синхронизировать историю событий»", time: minutesAgo(40) },
    { id: "e7", actor: "oleg", text: "Олег завершил задачу «Подготовить структуру README»", time: minutesAgo(95) },
    { id: "e8", actor: "steven", text: "Стивен начал задачу «Реализовать экран логина»", time: minutesAgo(140) },
    // события за вчера — для проверки выбора даты
    { id: "e9", actor: "oleg", text: "Олег завершил задачу «Создание Кабинета владельца»", time: minutesAgo(60 * 24 + 30) },
    { id: "e10", actor: "communicator", text: "Коммуникатор подвёл итоги дня", time: minutesAgo(60 * 24 + 45) },
  ];
}

/**
 * Точка подключения read-only API Коммуникатора.
 * Кабинет по-прежнему пытается получить /api/dashboard (это ничего не
 * ломает и не требует правок backend), но участники, запросы владельцу
 * и события на этом этапе — полностью локальная демонстрация: реального
 * источника (heartbeat, Neon, push) пока нет ни для одного из них.
 */
function demoData() {
  return { meta: { source: "demo" }, workspaces: getDemoWorkspaces(), ownerRequests: getDemoOwnerRequests(), events: getDemoEvents() };
}

function unavailableLiveData() {
  return {
    meta: { source: "error" },
    workspaces: [
      { id: "communicator", status: "STOPPED", line: "Реальные данные временно недоступны" },
      { id: "steven", status: "WAITING", line: "Состояние не загружено" },
      { id: "oleg", status: "WAITING", line: "Состояние не загружено" },
    ],
    ownerRequests: [],
    events: [],
  };
}

function getOwnerToken() {
  try { return sessionStorage.getItem(OWNER_TOKEN_SESSION_KEY); } catch { return null; }
}

function promptForOwnerToken() {
  return new Promise((resolve) => {
    openModal(
      "Подтверждение владельца",
      `<p>Введите временный ключ владельца, чтобы видеть реальные запросы.</p>
       <input type="password" id="ownerTokenInput" class="btn" style="width:100%;" autocomplete="off" />
       <button type="button" class="btn btn--primary" id="ownerTokenSubmit">Продолжить</button>`
    );
    document.getElementById("ownerTokenSubmit").addEventListener("click", () => {
      const value = document.getElementById("ownerTokenInput").value.trim();
      if (value) {
        try { sessionStorage.setItem(OWNER_TOKEN_SESSION_KEY, value); } catch {}
      }
      closeModal();
      resolve(value || null);
    });
  });
}

async function loadData() {
  const params = new URLSearchParams(window.location.search);
  const ownerMode = params.get(OWNER_LOGIN_QUERY_PARAM) === "1" || Boolean(getOwnerToken());
  if (!ownerMode) return demoData();

  let token = getOwnerToken();
  if (!token && params.get(OWNER_LOGIN_QUERY_PARAM) === "1") token = await promptForOwnerToken();
  if (!token) return demoData();

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
    const response = await fetch(`${OWNER_CABINET_API_URL}/dashboard`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    if (response.status === 401) {
      try { sessionStorage.removeItem(OWNER_TOKEN_SESSION_KEY); } catch {}
      return unavailableLiveData();
    }
    if (!response.ok) return unavailableLiveData();
    const payload = await response.json();
    return payload && payload.meta && payload.meta.source === "live" ? payload : unavailableLiveData();
  } catch {
    return unavailableLiveData();
  }
}

/* =========================================================
   2. СОСТОЯНИЕ ЭКРАНА
   ========================================================= */

const state = {
  data: null,
  eventsFilterDate: null, // YYYY-MM-DD, выставляется в init()
  eventsVisibleCount: EVENTS_INITIAL_COUNT,
};

/* =========================================================
   3. РЕНДЕР
   ========================================================= */

function formatTime(isoString) {
  return new Date(isoString).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function toDateInputValue(date) {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/* ---------------------- Сейчас выполняется ---------------------- */

function renderWorkspaceCards() {
  const container = document.getElementById("workspaceCards");
  container.innerHTML = "";

  state.data.workspaces.forEach((ws) => {
    const meta = WORKSPACE_META[ws.id];
    const statusMeta = WORK_STATUS_META[ws.status] || { label: ws.status, cssClass: "" };

    const card = document.createElement("div");
    card.className = `workspace-card ${meta.cssClass}`;
    card.innerHTML = `
      <div class="workspace-card__avatar" aria-hidden="true">${meta.initial}</div>
      <div class="workspace-card__body">
        <div class="workspace-card__name">${meta.name}</div>
        <div class="workspace-card__line">${escapeHtml(ws.line)}</div>
        <span class="work-status ${statusMeta.cssClass}">${statusMeta.label}</span>
      </div>
    `;
    container.appendChild(card);
  });
}

/* ---------------------- Запросы владельцу ---------------------- */

function getAskOwnerRequests() {
  return state.data.ownerRequests.filter((r) => r.status === "ASK");
}

/** Красный кружок: общее число нерешённых запросов, без ограничения сверху. */
function renderOwnerRequestsIndicator() {
  const el = document.getElementById("ownerRequestsIndicator");
  const count = getAskOwnerRequests().length;
  el.textContent = String(count);
  el.classList.toggle("hidden", count === 0);
  updateAppBadge(count);
}

function buildOwnerRequestCardHtml(req) {
  const meta = WORKSPACE_META[req.workspace];
  return `
    <div class="owner-request-card ${meta.cssClass}" id="owner-request-${req.id}">
      <div class="owner-request-card__from">
        <span class="owner-request-card__avatar" aria-hidden="true">${meta.initial}</span>
        <span class="owner-request-card__name">${meta.name}</span>
      </div>
      <div class="owner-request-card__summary">${escapeHtml(req.summary)}</div>
      <div class="owner-request-card__actions">
        <button type="button" class="btn btn--primary btn--small" data-action="owner-request-accept" data-id="${req.id}">Принять</button>
        <button type="button" class="btn btn--danger btn--small" data-action="owner-request-reject" data-id="${req.id}">Отклонить</button>
        <button type="button" class="btn btn--small" data-action="owner-request-detail" data-id="${req.id}">Подробнее</button>
      </div>
    </div>
  `;
}

/** Секция видна, только пока есть хотя бы один нерешённый запрос. */
function renderOwnerRequestsSection() {
  const section = document.getElementById("ownerRequestsSection");
  const list = document.getElementById("ownerRequestsList");
  const active = getAskOwnerRequests();

  section.classList.toggle("hidden", active.length === 0);
  list.innerHTML = active.map(buildOwnerRequestCardHtml).join("");
}

/* ---------------------- Последние события ---------------------- */

function getEventsForSelectedDate() {
  return state.data.events
    .filter((e) => toDateInputValue(new Date(e.time)) === state.eventsFilterDate)
    .sort((a, b) => new Date(b.time) - new Date(a.time));
}

function renderEvents() {
  const list = document.getElementById("eventsList");
  const emptyState = document.getElementById("eventsEmptyState");
  const showMoreBtn = document.getElementById("showMoreEventsBtn");

  const dayEvents = getEventsForSelectedDate();
  const visible = dayEvents.slice(0, state.eventsVisibleCount);

  list.innerHTML = "";
  visible.forEach((event) => {
    const meta = WORKSPACE_META[event.actor] || { cssClass: "" };
    const li = document.createElement("li");
    li.className = `event-item ${meta.cssClass}`;
    li.innerHTML = `
      <span class="event-item__dot" aria-hidden="true"></span>
      <span class="event-item__line"><strong>${formatTime(event.time)}</strong> — ${escapeHtml(event.text)}</span>
    `;
    list.appendChild(li);
  });

  emptyState.classList.toggle("hidden", dayEvents.length > 0);
  showMoreBtn.classList.toggle("hidden", dayEvents.length <= state.eventsVisibleCount);
}

function renderAll() {
  renderWorkspaceCards();
  renderOwnerRequestsSection();
  renderOwnerRequestsIndicator();
  renderEvents();
}

/* ---------------------- Модальное окно "Подробнее" ---------------------- */

function openModal(title, rowsHtml) {
  document.getElementById("modalTitle").textContent = title;
  document.getElementById("modalBody").innerHTML = rowsHtml;
  document.getElementById("modalOverlay").classList.remove("hidden");
}

function closeModal() {
  document.getElementById("modalOverlay").classList.add("hidden");
}

function modalRow(label, value) {
  return `<div class="modal__row"><span class="label">${label}</span><span class="value">${value}</span></div>`;
}

function openOwnerRequestDetailModal(id) {
  const req = state.data.ownerRequests.find((r) => r.id === id);
  if (!req) return;

  const meta = WORKSPACE_META[req.workspace];
  const statusLabel = req.status === "ASK" ? "Ожидает ответа" : req.status === "ACCEPTED" ? "Принято" : "Отклонено";

  const rows = [modalRow("От кого", meta.name), modalRow("Статус", statusLabel)].join("");
  openModal(`Запрос от ${meta.genitive}`, rows + `<p>${escapeHtml(req.detail || "")}</p>`);
}

/* =========================================================
   4. ОБРАБОТЧИКИ И PWA
   ========================================================= */

async function handleRefresh() {
  state.data = await loadData();
  state.eventsFilterDate = toDateInputValue(new Date());
  state.eventsVisibleCount = EVENTS_INITIAL_COUNT;
  document.getElementById("eventsDateFilter").value = state.eventsFilterDate;
  renderAll();
}

/**
 * Ответ владельца на запрос (Принять/Отклонить). НЕ выполняет никаких
 * сетевых запросов и никаких реальных действий — только меняет состояние
 * в браузере. Повторный ответ на уже отвеченный запрос заблокирован.
 */
function resolveOwnerRequest(id, status) {
  const req = state.data.ownerRequests.find((r) => r.id === id);
  if (!req || req.status !== "ASK") return null;

  req.status = status;
  req.answeredAt = new Date().toISOString();
  return req;
}

function answerOperationId(id, answer) {
  const key = `owner_answer_operation:${id}:${answer}`;
  try {
    let value = sessionStorage.getItem(key);
    if (!value) {
      value = crypto.randomUUID();
      sessionStorage.setItem(key, value);
    }
    return { key, value };
  } catch {
    return { key, value: crypto.randomUUID() };
  }
}

async function submitOwnerAnswer(id, answer) {
  const ownerToken = getOwnerToken();
  if (!ownerToken) return { ok: false, reason: "unauthorized" };
  const operation = answerOperationId(id, answer);
  try {
    const response = await fetch(`${OWNER_CABINET_API_URL}/owner-requests/${id}/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ answer, operation_id: operation.value }),
    });
    if (response.ok) {
      try { sessionStorage.removeItem(operation.key); } catch {}
      return { ok: true };
    }
    if (response.status === 409) {
      try { sessionStorage.removeItem(operation.key); } catch {}
      return { ok: false, reason: "state_conflict" };
    }
    if (response.status === 401) {
      try { sessionStorage.removeItem(OWNER_TOKEN_SESSION_KEY); } catch {}
      return { ok: false, reason: "unauthorized" };
    }
    return { ok: false, reason: "network" };
  } catch {
    return { ok: false, reason: "network" };
  }
}

function showOwnerAnswerError(reason) {
  const messages = {
    unauthorized: "Ключ владельца недействителен. Откройте кабинет по ссылке владельца и введите ключ заново.",
    state_conflict: "На этот запрос уже ответили. Экран обновлён.",
    network: "Ответ не сохранён. Проверьте соединение и повторите.",
  };
  openModal("Решение не сохранено", `<p>${messages[reason] || "Неизвестная ошибка."}</p>`);
}

function finishOwnerRequestUpdate() {
  renderOwnerRequestsSection();
  renderOwnerRequestsIndicator();
  renderEvents();
}

async function handleOwnerRequestAccept(id) {
  if (state.data.meta.source === "live") {
    const result = await submitOwnerAnswer(id, "ACCEPTED");
    if (!result.ok) showOwnerAnswerError(result.reason);
    state.data = await loadData();
    renderAll();
    return;
  }
  const req = resolveOwnerRequest(id, "ACCEPTED");
  if (!req) return;

  const meta = WORKSPACE_META[req.workspace];
  state.data.events.unshift({
    id: `e-owner-request-${id}-${Date.now()}`,
    actor: req.workspace,
    text: `Владелец принял решение по запросу от ${meta.genitive}`,
    time: req.answeredAt,
  });

  finishOwnerRequestUpdate();
}

async function handleOwnerRequestReject(id) {
  if (state.data.meta.source === "live") {
    const result = await submitOwnerAnswer(id, "REJECTED");
    if (!result.ok) showOwnerAnswerError(result.reason);
    state.data = await loadData();
    renderAll();
    return;
  }
  const req = resolveOwnerRequest(id, "REJECTED");
  if (!req) return;

  const meta = WORKSPACE_META[req.workspace];
  state.data.events.unshift({
    id: `e-owner-request-${id}-${Date.now()}`,
    actor: req.workspace,
    text: `Владелец отклонил запрос от ${meta.genitive}`,
    time: req.answeredAt,
  });

  finishOwnerRequestUpdate();
}

/**
 * Клик по "Поговорить с Коммуникатором": открывает проект ChatGPT в новой
 * вкладке/окне (window.open с target "_blank"), не заменяя текущий экран
 * кабинета и не добавляя никаких параметров к COMMUNICATOR_CHAT_URL.
 * На мобильных устройствах открытие через target="_blank" — стандартный
 * способ передать управление системному обработчику ссылки (Safari/ChatGPT).
 * Если ссылка не задана — только объясняющее сообщение, без перехода.
 */
function handleCommunicatorChatClick() {
  if (!COMMUNICATOR_CHAT_URL) {
    openModal(
      "Поговорить с Коммуникатором",
      `<p>Ссылка на Коммуникатор будет подключена после создания проекта ChatGPT.</p>`
    );
    return;
  }
  window.open(COMMUNICATOR_CHAT_URL, "_blank", "noopener");
}

function setupEventListeners() {
  document.getElementById("refreshBtn").addEventListener("click", handleRefresh);

  document.getElementById("eventsDateFilter").addEventListener("change", (e) => {
    state.eventsFilterDate = e.target.value;
    state.eventsVisibleCount = EVENTS_INITIAL_COUNT;
    renderEvents();
  });

  document.getElementById("showMoreEventsBtn").addEventListener("click", () => {
    state.eventsVisibleCount += EVENTS_PAGE_SIZE;
    renderEvents();
  });

  document.getElementById("modalClose").addEventListener("click", closeModal);
  document.getElementById("modalOverlay").addEventListener("click", (e) => {
    if (e.target.id === "modalOverlay") closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeModal();
  });

  // Делегирование кликов по кнопкам, которые рендерятся динамически
  document.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-action]");
    if (!btn) return;

    const { action, id } = btn.dataset;

    switch (action) {
      case "owner-request-accept":
        handleOwnerRequestAccept(id);
        break;
      case "owner-request-reject":
        handleOwnerRequestReject(id);
        break;
      case "owner-request-detail":
        openOwnerRequestDetailModal(id);
        break;
    }
  });
}

/* ---------------------- Offline / PWA / установка ---------------------- */

function updateOfflineBanner() {
  document.getElementById("offlineBanner").classList.toggle("hidden", navigator.onLine !== false);
}

/**
 * Значок с числом на иконке установленного PWA (Badging API).
 * Поддержка на iPhone ограничена и непроверяема из этой среды — вызывается
 * только при наличии API в браузере; при отсутствии ничего не имитируется,
 * внутренний красный индикатор в Кабинете остаётся основным источником.
 */
function updateAppBadge(count) {
  if (!("setAppBadge" in navigator)) return;
  try {
    if (count > 0) {
      navigator.setAppBadge(count).catch(() => {});
    } else if ("clearAppBadge" in navigator) {
      navigator.clearAppBadge().catch(() => {});
    }
  } catch (error) {
    // Badging API недоступен в этом браузере/ОС — не критично.
  }
}

let deferredInstallPrompt = null;

function isStandaloneDisplay() {
  return (
    window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true
  );
}

function isIosDevice() {
  return /iphone|ipad|ipod/i.test(window.navigator.userAgent);
}

function wasInstallHintDismissed() {
  try {
    return localStorage.getItem(INSTALL_HINT_DISMISSED_KEY) === "1";
  } catch (error) {
    return false;
  }
}

function dismissInstallHint() {
  try {
    localStorage.setItem(INSTALL_HINT_DISMISSED_KEY, "1");
  } catch (error) {
    // localStorage недоступен (например, приватный режим) — просто скрываем на сессию.
  }
  document.getElementById("installHint").classList.add("hidden");
}

function showInstallHint(mode) {
  if (isStandaloneDisplay() || wasInstallHintDismissed()) return;

  const hint = document.getElementById("installHint");
  const text = document.getElementById("installHintText");
  const actionBtn = document.getElementById("installActionBtn");

  if (mode === "prompt") {
    text.textContent = "Установите Кабинет владельца как приложение на этом устройстве.";
    actionBtn.hidden = false;
  } else if (mode === "ios") {
    text.textContent = "Установить на iPhone: «Поделиться» → «На экран Домой».";
    actionBtn.hidden = true;
  }

  hint.classList.remove("hidden");
}

function setupInstallHint() {
  document.getElementById("installHintDismiss").addEventListener("click", dismissInstallHint);

  document.getElementById("installActionBtn").addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    document.getElementById("installHint").classList.add("hidden");
  });

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    showInstallHint("prompt");
  });

  window.addEventListener("appinstalled", () => {
    document.getElementById("installHint").classList.add("hidden");
    deferredInstallPrompt = null;
  });

  // beforeinstallprompt на iOS Safari не срабатывает — показываем инструкцию сами.
  if (!isStandaloneDisplay() && isIosDevice() && !wasInstallHintDismissed()) {
    showInstallHint("ios");
  }
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./service-worker.js").catch(() => {
      // Офлайн-оболочка — необязательная возможность; ошибку регистрации не считаем критичной.
    });
  });
}

/* =========================================================
   ИНИЦИАЛИЗАЦИЯ
   ========================================================= */

async function init() {
  state.eventsFilterDate = toDateInputValue(new Date());
  document.getElementById("eventsDateFilter").value = state.eventsFilterDate;

  state.data = await loadData();
  setupEventListeners();
  renderAll();

  document.getElementById("chatWithCommunicatorBtn").addEventListener("click", handleCommunicatorChatClick);

  updateOfflineBanner();
  window.addEventListener("online", updateOfflineBanner);
  window.addEventListener("offline", updateOfflineBanner);

  setupInstallHint();
  registerServiceWorker();
}

document.addEventListener("DOMContentLoaded", () => {
  init();
});
