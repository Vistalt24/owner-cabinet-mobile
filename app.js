/* =========================================================
   Кабинет владельца — логика приложения
   -----------------------------------------------------------
   Файл разбит на четыре части:
     1. ДАННЫЕ    — участники, справочники, демонстрационные данные.
     2. СОСТОЯНИЕ — текущее состояние экрана.
     3. РЕНДЕР    — функции отрисовки блоков интерфейса.
     4. ОБРАБОТЧИКИ И PWA — клики, обновление, офлайн, установка.
   ========================================================= */

/* =========================================================
   1. ДАННЫЕ
   ========================================================= */

/**
 * Три видимых участника. Коммуникатор — это Генерал, который управляет
 * всей работой и общается с владельцем, а не отдельная программа/машина.
 */
const WORKSPACE_META = {
  communicator: { name: "Коммуникатор", genitive: "Коммуникатора", initial: "К", cssClass: "workspace-communicator", subtitle: "" },
  steven: { name: "Стивен", genitive: "Стивена", initial: "С", cssClass: "workspace-steven", subtitle: "ПК-1 · Student" },
  oleg: { name: "Олег", genitive: "Олега", initial: "О", cssClass: "workspace-oleg", subtitle: "ПК-2 · Connect" },
};

/** Короткий статус карточки участника. LIMIT — отдельный статус, не путать со STOPPED. */
const WORK_STATUS_META = {
  RUNNING: { label: "работает", cssClass: "work-status-running" },
  WAITING: { label: "ожидает", cssClass: "work-status-waiting" },
  STOPPED: { label: "остановлен", cssClass: "work-status-stopped" },
  DONE: { label: "завершил", cssClass: "work-status-done" },
  LIMIT: { label: "Достигнут лимит Claude", cssClass: "work-status-limit" },
};

/** Адрес локального read-only API. Тот же источник, что раздаёт кабинет. */
const API_DASHBOARD_URL = "/api/dashboard";
const API_TIMEOUT_MS = 2500;
const OWNER_CABINET_API_URL = "https://owner-cabinet-api.leshchynskyy.chatgpt.site/api";
const OWNER_TOKEN_SESSION_KEY = "communicator_owner_token";
const OWNER_LOGIN_QUERY_PARAM = "owner";

/**
 * Рабочее время и очередь задач — минимальный контракт (см. docs/memory/STATUS.md
 * в репозитории Коммуникатора). Backend для этих путей пока не развёрнут на
 * живом хостинге — запросы честно завершатся ошибкой/404, интерфейс покажет
 * "источник не подключён", а не придуманные данные.
 */
const WORK_SESSIONS_START_URL = `${OWNER_CABINET_API_URL}/work-sessions/start`;
const WORK_SESSIONS_STOP_URL = `${OWNER_CABINET_API_URL}/work-sessions/stop`;
const WORK_SESSIONS_SUMMARY_URL = `${OWNER_CABINET_API_URL}/work-sessions/summary`;
const TASKS_URL = `${OWNER_CABINET_API_URL}/tasks`;

const AUTO_REFRESH_INTERVAL_MS = 30000;
const WORK_TIME_TICK_INTERVAL_MS = 1000;

/**
 * Единственное место для ссылки на проект ChatGPT ("Коммуникатор").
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
 * Демонстрационные карточки "Сейчас выполняется". Полностью локальные
 * данные — используются только когда владелец не авторизован (?owner=1
 * не открыт или ключ не введён).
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
      status: "LIMIT",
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
 * Демонстрационные запросы владельцу. Каждый относится ровно к одному из
 * трёх участников (communicator/steven/oleg).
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

/** Демонстрационные события. У каждого события есть автор (actor). */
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
    { id: "e9", actor: "oleg", text: "Олег завершил задачу «Создание Кабинета владельца»", time: minutesAgo(60 * 24 + 30) },
    { id: "e10", actor: "communicator", text: "Коммуникатор подвёл итоги дня", time: minutesAgo(60 * 24 + 45) },
  ];
}

/**
 * Демо-данные кэшируются на время сессии страницы (не пересоздаются на
 * каждый refresh/автообновление) — иначе автообновление каждые 30 секунд
 * незаметно "воскрешало" бы уже отвеченные демо-запросы обратно в ASK.
 */
let demoDataCache = null;

function demoData() {
  if (!demoDataCache) {
    demoDataCache = { meta: { source: "demo" }, workspaces: getDemoWorkspaces(), ownerRequests: getDemoOwnerRequests(), events: getDemoEvents() };
  }
  return demoDataCache;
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

function isOwnerMode() {
  const params = new URLSearchParams(window.location.search);
  return params.get(OWNER_LOGIN_QUERY_PARAM) === "1" || Boolean(getOwnerToken());
}

function promptForOwnerToken() {
  return new Promise((resolve) => {
    openModal(
      "Подтверждение владельца",
      `<p>Введите временный ключ владельца, чтобы видеть реальные запросы.</p>
       <input type="password" id="ownerTokenInput" class="btn" style="width:100%;" autocomplete="off" />
       <button type="button" class="btn btn--primary" id="ownerTokenSubmit">Продолжить</button>`,
      null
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
  const ownerMode = isOwnerMode();
  if (!ownerMode) return demoData();

  const params = new URLSearchParams(window.location.search);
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
  isMutating: false, // true во время Принять/Отклонить — блокирует автообновление
  requestsPanelOpen: false,
  workTime: {
    active: false,
    sessionId: null,
    startedAtMs: null,
    totals: { today: null, week: null, month: null },
    period: "today",
    customFrom: null,
    customTo: null,
    lastUpdatedAt: null,
    unavailable: false,
    busy: false,
  },
  taskQueue: {
    items: null, // null = не загружено/недоступно, [] = загружено и пусто
    unavailable: false,
    projectFilter: "",
    statusFilter: "",
  },
};

let autoRefreshTimer = null;
let workTimeTickTimer = null;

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

function formatDurationSeconds(totalSeconds) {
  if (totalSeconds == null) return "—";
  const s = Math.max(0, Math.floor(totalSeconds));
  const hh = String(Math.floor(s / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return hh === "00" ? `${mm}:${ss}` : `${hh}:${mm}:${ss}`;
}

/* ---------------------- Синхронизация ---------------------- */

function setSyncStatus(message, isError) {
  const el = document.getElementById("syncStatus");
  el.textContent = message;
  el.classList.toggle("sync-status--error", Boolean(isError));
}

function markSyncSuccess() {
  const now = new Date();
  setSyncStatus(`Обновлено: ${formatTime(now.toISOString())}`, false);
}

/* ---------------------- Сейчас выполняется ---------------------- */

function lastEventTimeFor(workspaceId) {
  const events = (state.data.events || []).filter((e) => e.actor === workspaceId);
  if (events.length === 0) return null;
  return events.reduce((latest, e) => (new Date(e.time) > new Date(latest.time) ? e : latest)).time;
}

function renderWorkspaceCards() {
  const container = document.getElementById("workspaceCards");
  container.innerHTML = "";

  state.data.workspaces.forEach((ws) => {
    const meta = WORKSPACE_META[ws.id];
    const statusMeta = WORK_STATUS_META[ws.status] || { label: ws.status, cssClass: "" };
    const lastEventTime = lastEventTimeFor(ws.id);

    const card = document.createElement("div");
    card.className = `workspace-card ${meta.cssClass}`;
    card.innerHTML = `
      <div class="workspace-card__avatar" aria-hidden="true">${meta.initial}</div>
      <div class="workspace-card__body">
        <div class="workspace-card__name">${meta.name}</div>
        ${meta.subtitle ? `<div class="workspace-card__subtitle">${meta.subtitle}</div>` : ""}
        <div class="workspace-card__line">${escapeHtml(ws.line)}</div>
        <div class="workspace-card__footer">
          <span class="work-status ${statusMeta.cssClass}">${statusMeta.label}</span>
          <button type="button" class="btn btn--small" data-action="workspace-detail" data-id="${ws.id}">Подробнее</button>
        </div>
        ${lastEventTime ? `<span class="workspace-card__static-note">Последнее событие: ${formatTime(lastEventTime)}</span>` : ""}
      </div>
    `;
    container.appendChild(card);
  });
}

function openWorkspaceDetailModal(id) {
  const ws = state.data.workspaces.find((w) => w.id === id);
  const meta = WORKSPACE_META[id];
  if (!ws || !meta) return;

  const statusMeta = WORK_STATUS_META[ws.status] || { label: ws.status };
  const lastEventTime = lastEventTimeFor(id);

  const rows = [
    modalRow("Статус", statusMeta.label),
    lastEventTime ? modalRow("Последнее событие", formatTime(lastEventTime)) : "",
  ].join("");

  const note =
    state.data.meta.source === "live"
      ? `<p class="empty-state">Статус пока фиксированный на сервере, не в реальном времени — это честно отражает текущее ограничение, не «работает» без подтверждения.</p>`
      : "";

  openModal(meta.name, rows + `<p>${escapeHtml(ws.line)}</p>` + note, null);
}

/* ---------------------- Запросы владельцу ---------------------- */

function getAskOwnerRequests() {
  return state.data.ownerRequests.filter((r) => r.status === "ASK");
}

function renderOwnerRequestsIndicator() {
  const count = getAskOwnerRequests().length;

  const topbarBtn = document.getElementById("topbarRequestsBtn");
  const indicator = document.getElementById("ownerRequestsIndicator");
  indicator.textContent = String(count);
  indicator.classList.toggle("hidden", count === 0);
  topbarBtn.classList.toggle("hidden", count === 0);

  const row = document.getElementById("ownerRequestsRow");
  const rowCount = document.getElementById("ownerRequestsRowCount");
  rowCount.textContent = String(count);
  row.classList.toggle("hidden", count === 0);

  updateAppBadge(count);

  // Если панель запросов открыта — обновляем её содержимое на месте,
  // а если запросов больше не осталось — закрываем панель сами.
  if (state.requestsPanelOpen) {
    if (count === 0) {
      closeModal();
    } else {
      renderOwnerRequestsPanelBody();
    }
  }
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

function renderOwnerRequestsPanelBody() {
  const active = getAskOwnerRequests();
  document.getElementById("modalBody").innerHTML =
    active.length > 0 ? active.map(buildOwnerRequestCardHtml).join("") : `<p class="empty-state">Запросов больше нет.</p>`;
}

/** Открывает панель со всеми реальными запросами (топбар "Запросы" и компактная строка ведут сюда). */
function openOwnerRequestsPanel() {
  openModal("Требуется моё решение", "", "requests");
  renderOwnerRequestsPanelBody();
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
  renderOwnerRequestsIndicator();
  renderEvents();
}

/* ---------------------- Модальное окно ---------------------- */

function openModal(title, bodyHtml, kind) {
  state.requestsPanelOpen = kind === "requests";
  document.getElementById("modalTitle").textContent = title;
  document.getElementById("modalBody").innerHTML = bodyHtml;
  document.getElementById("modalOverlay").classList.remove("hidden");
}

function closeModal() {
  state.requestsPanelOpen = false;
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
  openModal(`Запрос от ${meta.genitive}`, rows + `<p>${escapeHtml(req.detail || "")}</p>`, null);
}

/* ---------------------- Рабочее время ---------------------- */

function apiHeaders(token) {
  return { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
}

function renderWorkTime() {
  const body = document.getElementById("workTimeBody");
  const unavailable = document.getElementById("workTimeUnavailable");

  if (!isOwnerMode()) {
    body.classList.add("hidden");
    unavailable.textContent = "Доступно после входа владельца.";
    unavailable.classList.remove("hidden");
    return;
  }

  if (state.workTime.unavailable) {
    body.classList.add("hidden");
    unavailable.textContent = "Источник рабочего времени пока не подключён.";
    unavailable.classList.remove("hidden");
    return;
  }

  body.classList.remove("hidden");
  unavailable.classList.add("hidden");

  const statusEl = document.getElementById("workTimeStatus");
  const toggleBtn = document.getElementById("workTimeToggleBtn");

  if (state.workTime.active && state.workTime.startedAtMs) {
    const elapsedSeconds = Math.floor((Date.now() - state.workTime.startedAtMs) / 1000);
    statusEl.textContent = `Работаете: ${formatDurationSeconds(elapsedSeconds)}`;
    toggleBtn.textContent = "Закончить работу";
  } else {
    statusEl.textContent = "Сейчас не работаете";
    toggleBtn.textContent = "Начать работу";
  }
  toggleBtn.disabled = state.workTime.busy;

  document.getElementById("workTimeTotalToday").textContent = formatDurationSeconds(state.workTime.totals.today);
  document.getElementById("workTimeTotalWeek").textContent = formatDurationSeconds(state.workTime.totals.week);
  document.getElementById("workTimeTotalMonth").textContent = formatDurationSeconds(state.workTime.totals.month);

  document.getElementById("workTimeUpdated").textContent = state.workTime.lastUpdatedAt
    ? `Обновлено: ${formatTime(state.workTime.lastUpdatedAt)}`
    : "Обновлено: —";
}

function workTimeSummaryUrl() {
  const p = state.workTime.period;
  if (p === "custom" && state.workTime.customFrom && state.workTime.customTo) {
    return `${WORK_SESSIONS_SUMMARY_URL}?from=${state.workTime.customFrom}&to=${state.workTime.customTo}`;
  }
  return `${WORK_SESSIONS_SUMMARY_URL}?period=${p === "custom" ? "today" : p}`;
}

async function fetchWorkTimeSummary() {
  if (!isOwnerMode()) return;
  const token = getOwnerToken();
  if (!token) return;

  try {
    const response = await fetch(workTimeSummaryUrl(), { headers: apiHeaders(token) });
    if (response.status === 404) {
      state.workTime.unavailable = true;
      renderWorkTime();
      return;
    }
    if (!response.ok) {
      // Сеть/сервер ответили ошибкой — старые данные остаются, только заметка.
      renderWorkTime();
      return;
    }
    const payload = await response.json();
    state.workTime.unavailable = false;
    state.workTime.totals = {
      today: payload.today_seconds ?? payload.today ?? null,
      week: payload.week_seconds ?? payload.week ?? null,
      month: payload.month_seconds ?? payload.month ?? null,
    };
    if (payload.active_session) {
      state.workTime.active = true;
      state.workTime.sessionId = payload.active_session.id;
      state.workTime.startedAtMs = new Date(payload.active_session.started_at).getTime();
      startWorkTimeTicker();
    } else {
      state.workTime.active = false;
      state.workTime.sessionId = null;
      state.workTime.startedAtMs = null;
      stopWorkTimeTicker();
    }
    state.workTime.lastUpdatedAt = new Date().toISOString();
    renderWorkTime();
  } catch {
    renderWorkTime();
  }
}

function startWorkTimeTicker() {
  if (workTimeTickTimer) return;
  workTimeTickTimer = setInterval(() => {
    if (state.workTime.active) renderWorkTime();
  }, WORK_TIME_TICK_INTERVAL_MS);
}

function stopWorkTimeTicker() {
  if (workTimeTickTimer) {
    clearInterval(workTimeTickTimer);
    workTimeTickTimer = null;
  }
}

async function handleWorkTimeToggle() {
  const token = getOwnerToken();
  if (!token || state.workTime.busy) return;

  state.workTime.busy = true;
  renderWorkTime();

  const url = state.workTime.active ? WORK_SESSIONS_STOP_URL : WORK_SESSIONS_START_URL;
  try {
    const response = await fetch(url, { method: "POST", headers: apiHeaders(token) });
    if (response.status === 404) {
      state.workTime.unavailable = true;
    } else if (response.ok) {
      await fetchWorkTimeSummary();
    } else {
      setSyncStatus("Не удалось изменить рабочую сессию. Повторите позже.", true);
    }
  } catch {
    setSyncStatus("Не удалось изменить рабочую сессию. Проверьте соединение.", true);
  } finally {
    state.workTime.busy = false;
    renderWorkTime();
  }
}

function setupWorkTimeControls() {
  document.getElementById("workTimeToggleBtn").addEventListener("click", handleWorkTimeToggle);
  document.getElementById("workTimeRefreshBtn").addEventListener("click", fetchWorkTimeSummary);

  document.getElementById("workTimePeriodSelect").addEventListener("change", (e) => {
    state.workTime.period = e.target.value;
    const isCustom = state.workTime.period === "custom";
    document.getElementById("workTimeFrom").classList.toggle("hidden", !isCustom);
    document.getElementById("workTimeTo").classList.toggle("hidden", !isCustom);
    if (!isCustom) fetchWorkTimeSummary();
  });

  document.getElementById("workTimeFrom").addEventListener("change", (e) => {
    state.workTime.customFrom = e.target.value;
    if (state.workTime.customFrom && state.workTime.customTo) fetchWorkTimeSummary();
  });
  document.getElementById("workTimeTo").addEventListener("change", (e) => {
    state.workTime.customTo = e.target.value;
    if (state.workTime.customFrom && state.workTime.customTo) fetchWorkTimeSummary();
  });
}

/* ---------------------- Очередь задач ---------------------- */

function renderTaskQueue() {
  const list = document.getElementById("taskQueueList");
  const empty = document.getElementById("taskQueueEmpty");
  const unavailable = document.getElementById("taskQueueUnavailable");
  const filters = document.getElementById("taskQueueFilters");

  if (!isOwnerMode()) {
    list.innerHTML = "";
    empty.classList.add("hidden");
    filters.classList.add("hidden");
    unavailable.textContent = "Доступно после входа владельца.";
    unavailable.classList.remove("hidden");
    return;
  }

  if (state.taskQueue.unavailable) {
    list.innerHTML = "";
    empty.classList.add("hidden");
    filters.classList.add("hidden");
    unavailable.textContent = "Источник задач пока не подключён.";
    unavailable.classList.remove("hidden");
    return;
  }

  unavailable.classList.add("hidden");

  const items = state.taskQueue.items || [];
  if (items.length === 0 && !state.taskQueue.projectFilter && !state.taskQueue.statusFilter) {
    filters.classList.add("hidden");
    list.innerHTML = "";
    empty.classList.remove("hidden");
    return;
  }

  filters.classList.remove("hidden");

  const filtered = items.filter((t) => {
    if (state.taskQueue.projectFilter && t.project !== state.taskQueue.projectFilter) return false;
    if (state.taskQueue.statusFilter && t.status !== state.taskQueue.statusFilter) return false;
    return true;
  });

  empty.classList.toggle("hidden", filtered.length > 0);
  list.innerHTML = filtered
    .map(
      (t) => `
    <div class="task-row">
      <div class="task-row__title">${escapeHtml(t.title)}</div>
      <div class="task-row__meta">
        <span>${escapeHtml(t.project)}</span>
        <span>${escapeHtml(t.assignee || "—")}</span>
        <span>${escapeHtml(t.status)}</span>
      </div>
    </div>
  `
    )
    .join("");
}

function populateTaskQueueFilters() {
  const items = state.taskQueue.items || [];
  const projects = [...new Set(items.map((t) => t.project))];
  const statuses = [...new Set(items.map((t) => t.status))];

  const projectSelect = document.getElementById("taskQueueProjectFilter");
  const statusSelect = document.getElementById("taskQueueStatusFilter");

  projectSelect.innerHTML =
    `<option value="">Все проекты</option>` + projects.map((p) => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join("");
  statusSelect.innerHTML =
    `<option value="">Все статусы</option>` + statuses.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
}

async function fetchTaskQueue() {
  if (!isOwnerMode()) {
    renderTaskQueue();
    return;
  }
  const token = getOwnerToken();
  if (!token) return;

  const query = new URLSearchParams();
  if (state.taskQueue.projectFilter) query.set("project", state.taskQueue.projectFilter);
  if (state.taskQueue.statusFilter) query.set("status", state.taskQueue.statusFilter);
  const url = query.toString() ? `${TASKS_URL}?${query}` : TASKS_URL;

  try {
    const response = await fetch(url, { headers: apiHeaders(token) });
    if (response.status === 404) {
      state.taskQueue.unavailable = true;
      renderTaskQueue();
      return;
    }
    if (!response.ok) {
      renderTaskQueue();
      return;
    }
    const payload = await response.json();
    state.taskQueue.unavailable = false;
    state.taskQueue.items = Array.isArray(payload.tasks) ? payload.tasks : Array.isArray(payload) ? payload : [];
    populateTaskQueueFilters();
    renderTaskQueue();
  } catch {
    renderTaskQueue();
  }
}

function setupTaskQueueControls() {
  document.getElementById("taskQueueProjectFilter").addEventListener("change", (e) => {
    state.taskQueue.projectFilter = e.target.value;
    renderTaskQueue();
  });
  document.getElementById("taskQueueStatusFilter").addEventListener("change", (e) => {
    state.taskQueue.statusFilter = e.target.value;
    renderTaskQueue();
  });
}

/* =========================================================
   4. ОБРАБОТЧИКИ И PWA
   ========================================================= */

/** Общая точка обновления данных дашборда — используется и вручную, и автоматически.
 *  Не сбрасывает выбранную дату событий и раскрытые блоки. */
async function refreshDashboardData() {
  if (state.isMutating) return;
  try {
    const fresh = await loadData();
    state.data = fresh;
    renderAll();
    if (fresh.meta.source === "live" || fresh.meta.source === "demo") {
      markSyncSuccess();
    } else {
      setSyncStatus("Не удалось обновить. Показаны последние данные.", true);
    }
  } catch {
    setSyncStatus("Не удалось обновить. Показаны последние данные.", true);
  }
}

async function handleManualRefresh() {
  await refreshDashboardData();
  await fetchWorkTimeSummary();
  await fetchTaskQueue();
}

function startAutoRefresh() {
  if (autoRefreshTimer) return;
  autoRefreshTimer = setInterval(() => {
    if (state.isMutating) return;
    refreshDashboardData();
    fetchWorkTimeSummary();
  }, AUTO_REFRESH_INTERVAL_MS);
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

function resolveOwnerRequest(id, status) {
  const req = state.data.ownerRequests.find((r) => r.id === id);
  if (!req || req.status !== "ASK") return null;

  req.status = status;
  req.answeredAt = new Date().toISOString();
  return req;
}

async function submitOwnerAnswer(id, answer) {
  const ownerToken = getOwnerToken();
  if (!ownerToken) return { ok: false, reason: "unauthorized" };
  const operation = answerOperationId(id, answer);
  try {
    const response = await fetch(`${OWNER_CABINET_API_URL}/owner-requests/${id}/answer`, {
      method: "POST",
      headers: apiHeaders(ownerToken),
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
  openModal("Решение не сохранено", `<p>${messages[reason] || "Неизвестная ошибка."}</p>`, null);
}

async function handleOwnerRequestAnswer(id, answer) {
  state.isMutating = true;
  try {
    if (state.data.meta.source === "live") {
      const result = await submitOwnerAnswer(id, answer);
      if (!result.ok) {
        showOwnerAnswerError(result.reason);
        return;
      }
      state.data = await loadData();
      renderAll();
      return;
    }

    const req = resolveOwnerRequest(id, answer);
    if (!req) return;
    const meta = WORKSPACE_META[req.workspace];
    const verb = answer === "ACCEPTED" ? "принял" : "отклонил";
    state.data.events.unshift({
      id: `e-owner-request-${id}-${Date.now()}`,
      actor: req.workspace,
      text: `Владелец ${verb} запрос от ${meta.genitive}`,
      time: req.answeredAt,
    });
    renderAll();
  } finally {
    state.isMutating = false;
  }
}

function handleCommunicatorChatClick() {
  if (!COMMUNICATOR_CHAT_URL) {
    openModal(
      "Поговорить с Коммуникатором",
      `<p>Ссылка на Коммуникатор будет подключена после создания проекта ChatGPT.</p>`,
      null
    );
    return;
  }
  window.open(COMMUNICATOR_CHAT_URL, "_blank", "noopener");
}

function setupEventListeners() {
  document.getElementById("refreshBtn").addEventListener("click", handleManualRefresh);
  document.getElementById("topbarRequestsBtn").addEventListener("click", openOwnerRequestsPanel);
  document.getElementById("ownerRequestsRow").addEventListener("click", openOwnerRequestsPanel);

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

  document.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-action]");
    if (!btn) return;

    const { action, id } = btn.dataset;

    switch (action) {
      case "owner-request-accept":
        handleOwnerRequestAnswer(id, "ACCEPTED");
        break;
      case "owner-request-reject":
        handleOwnerRequestAnswer(id, "REJECTED");
        break;
      case "owner-request-detail":
        openOwnerRequestDetailModal(id);
        break;
      case "workspace-detail":
        openWorkspaceDetailModal(id);
        break;
    }
  });

  setupWorkTimeControls();
  setupTaskQueueControls();
}

/* ---------------------- Offline / PWA / установка ---------------------- */

function updateOfflineBanner() {
  document.getElementById("offlineBanner").classList.toggle("hidden", navigator.onLine !== false);
}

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
  if (state.data.meta.source === "live" || state.data.meta.source === "demo") {
    markSyncSuccess();
  } else {
    setSyncStatus("Не удалось обновить. Показаны последние данные.", true);
  }

  renderWorkTime();
  renderTaskQueue();
  if (isOwnerMode()) {
    fetchWorkTimeSummary();
    fetchTaskQueue();
  }

  document.getElementById("chatWithCommunicatorBtn").addEventListener("click", handleCommunicatorChatClick);

  updateOfflineBanner();
  window.addEventListener("online", updateOfflineBanner);
  window.addEventListener("offline", updateOfflineBanner);

  setupInstallHint();
  registerServiceWorker();
  startAutoRefresh();
}

document.addEventListener("DOMContentLoaded", () => {
  init();
});
