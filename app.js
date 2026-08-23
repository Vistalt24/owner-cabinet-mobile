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
// Render (текущий хостинг Owner Cabinet API) может "усыплять" неактивный
// инстанс — первый запрос после паузы может занять намного дольше обычного
// на холодный старт. API_TIMEOUT_MS — бюджет для обычного (уже тёплого)
// запроса; API_RETRY_TIMEOUT_MS — бюджет ОДНОГО повтора, если первая
// попытка не уложилась (см. fetchWithColdStartRetry ниже) — так холодный
// старт не заставляет ждать 15с даже тогда, когда инстанс и так был тёплым.
const API_TIMEOUT_MS = 8000;
const API_RETRY_TIMEOUT_MS = 15000;

/** Один прозрачный повтор с увеличенным таймаутом при обрыве/ошибке первой
 *  попытки — покрывает холодный старт Render. GET-запросы идемпотентны,
 *  повтор безопасен в любом случае обрыва (таймаут, обрыв сети и т.п.). */
async function fetchWithColdStartRetry(url, options) {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
    const response = await fetch(url, { ...options, signal: controller.signal });
    clearTimeout(timeoutId);
    return response;
  } catch {
    const retryController = new AbortController();
    const retryTimeoutId = setTimeout(() => retryController.abort(), API_RETRY_TIMEOUT_MS);
    const response = await fetch(url, { ...options, signal: retryController.signal });
    clearTimeout(retryTimeoutId);
    return response;
  }
}
const OWNER_CABINET_API_URL = "https://owner-cabinet-mobile.onrender.com";
// localStorage (not sessionStorage): the owner's login must survive a normal
// close/reopen of the mobile page/PWA, not just the current tab lifetime.
const OWNER_TOKEN_STORAGE_KEY = "communicator_owner_token";
const OWNER_LOGIN_QUERY_PARAM = "owner";

/**
 * Рабочее время — минимальный контракт (см. docs/memory/STATUS.md в
 * репозитории Коммуникатора). Backend развёрнут на Render (см.
 * render.yaml/DEPLOYMENT_NOTES.md в backend-prep/).
 *
 * Очередь задач сознательно НЕ подключается к API вообще: по архитектурному
 * решению владельца она принадлежит Core/рабочей памяти Коммуникатора, и
 * Кабинет не заводит собственное хранилище/зеркало до утверждения контракта
 * синхронизации. Интерфейс всегда честно показывает "источник не подключён" —
 * без попытки сетевого запроса.
 */
const WORK_SESSIONS_START_URL = `${OWNER_CABINET_API_URL}/work-sessions/start`;
const WORK_SESSIONS_STOP_URL = `${OWNER_CABINET_API_URL}/work-sessions/stop`;
const WORK_SESSIONS_SUMMARY_URL = `${OWNER_CABINET_API_URL}/work-sessions/summary`;

/**
 * Push-уведомления — контракт см. PUSH_API_SPEC.md. Backend развёрнут на
 * Render; эндпоинты — единственные под префиксом /api/push/*, остальные
 * маршруты (dashboard/owner-requests/work-sessions) префикса не имеют.
 */
const PUSH_CONFIG_URL = `${OWNER_CABINET_API_URL}/api/push/config`;
const PUSH_SUBSCRIPTIONS_URL = `${OWNER_CABINET_API_URL}/api/push/subscriptions`;
const PUSH_SUBSCRIPTION_ID_KEY = "communicator_push_subscription_id";
const REQUEST_ID_QUERY_PARAM = "request_id";

const AUTO_REFRESH_INTERVAL_MS = 30000;
const WORK_TIME_TICK_INTERVAL_MS = 1000;

/**
 * Единственное место для ссылки на проект ChatGPT ("Коммуникатор").
 */
const COMMUNICATOR_CHAT_URL =
  "https://chatgpt.com/g/g-p-6a85d890fc048191bf952fc7fd2f065c-kommunikator/project";

/**
 * Единственное централизованное место для целевых ссылок запуска всех
 * трёх рабочих зон ("простой мобильный лаунчер", см. задание).
 *
 * Student (mein_deutsch, окно процесса буквально называется "STUDENT
 * server") и Connect (Vistalt Connect, этот же репозиторий) — оба пока
 * НЕ имеют стабильного публичного адреса своего собственного
 * пользовательского приложения:
 *   - Student поднимается локально командой start_student.bat и открыт
 *     только на http://127.0.0.1:5000 той машины, где его запустили —
 *     не задеплоен, публичного/стабильного адреса нет;
 *   - Connect (Pflege-система из CLAUDE.md этого репозитория) ещё не
 *     реализован как приложение вообще — есть только Supabase-скелет
 *     под чисто локальную разработку (`supabase/config.toml`, порты
 *     127.0.0.1) и инфраструктура доставки задач исполнителю
 *     (agent-connect.yml), но не сама Pflege-система.
 * GitHub Issues Mailbox (label steven-task/alex-task в
 * Vistalt24/communicator) — это транспорт ДОСТАВКИ ЗАДАЧ агентам, а не
 * пользовательское приложение Student/Connect, поэтому сюда намеренно
 * НЕ подставлен как замена (см. правку задания от владельца).
 * Пустая строка = ссылка ещё не подключена; UI сам покажет заглушку
 * (см. handleWorkspaceLaunchClick) — подставить настоящий адрес, когда
 * он появится, можно будет только здесь, без правок разметки/обработчиков.
 */
const WORKSPACE_LAUNCH_URLS = {
  communicator: COMMUNICATOR_CHAT_URL,
  steven: "",
  oleg: "",
};

/** Ключ localStorage: подсказку установки PWA один раз скрыли — больше не показывать. */
const INSTALL_HINT_DISMISSED_KEY = "communicator_install_hint_dismissed";

/** Сколько последних событий показывать в свёрнутом виде. */
const EVENTS_INITIAL_COUNT = 4;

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
  try { return localStorage.getItem(OWNER_TOKEN_STORAGE_KEY); } catch { return null; }
}

function hasOwnerToken() {
  return Boolean(getOwnerToken());
}

function isOwnerMode() {
  const params = new URLSearchParams(window.location.search);
  return params.get(OWNER_LOGIN_QUERY_PARAM) === "1" || Boolean(getOwnerToken());
}

/** Проверяет токен реальным запросом — не просто сохраняет то, что ввели. */
async function verifyOwnerToken(token) {
  try {
    const response = await fetchWithColdStartRetry(`${OWNER_CABINET_API_URL}/dashboard`, {
      headers: apiHeaders(token),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Единая точка входа владельца — вызывается и автоматически (?owner=1),
 * и по явному нажатию «Войти как владелец» из рабочего времени или
 * уведомлений (нужен собственный вход внутри самого приложения, а не
 * только через ?owner=1, для установленного PWA и для случая, когда
 * localStorage уже был очищен вручную).
 * Токен проверяется настоящим запросом ПЕРЕД сохранением: неверный
 * код не попадает в localStorage и не закрывает окно.
 */
function openOwnerLoginModal() {
  return new Promise((resolve) => {
    openModal(
      "Вход владельца",
      `<form id="ownerLoginForm">
         <p>Введите код владельца, чтобы увидеть реальные данные Кабинета.</p>
         <input
           type="password"
           id="ownerTokenInput"
           name="owner-token"
           autocomplete="current-password"
           class="btn"
           style="width:100%;"
         />
         <p class="owner-login-error hidden" id="ownerLoginError">Код владельца неверен.</p>
         <button type="submit" class="btn btn--primary" id="ownerTokenSubmit" style="margin-top:10px;">Продолжить</button>
       </form>`,
      null
    );

    const form = document.getElementById("ownerLoginForm");
    const input = document.getElementById("ownerTokenInput");
    const errorEl = document.getElementById("ownerLoginError");
    const submitBtn = document.getElementById("ownerTokenSubmit");
    input.focus();

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const value = input.value.trim();
      if (!value || submitBtn.disabled) return;

      submitBtn.disabled = true;
      errorEl.classList.add("hidden");

      const valid = await verifyOwnerToken(value);

      if (!valid) {
        submitBtn.disabled = false;
        errorEl.classList.remove("hidden");
        input.value = "";
        input.focus();
        return; // окно не закрывается, неверный токен не сохраняется
      }

      try { localStorage.setItem(OWNER_TOKEN_STORAGE_KEY, value); } catch {}
      closeModal();
      resolve(value);
    });
  });
}

/** После успешного входа — сразу реальные данные, без перезагрузки страницы. */
async function refreshAfterOwnerLogin() {
  const fresh = await loadAndApplyDashboardData();
  renderAll();
  if (!fresh) {
    // superseded by a newer /dashboard request — that one will report its own status
  } else if (fresh.meta.source === "live") {
    markSyncSuccess();
  } else {
    setSyncStatus("Не удалось обновить. Показаны последние данные.", true);
  }
  renderWorkTime();
  await fetchWorkTimeSummary();
  renderNotificationsSetting();
  await refreshNotificationsState();
}

async function handleOwnerLoginButtonClick() {
  await openOwnerLoginModal();
  await refreshAfterOwnerLogin();
}

async function loadData() {
  const ownerMode = isOwnerMode();
  if (!ownerMode) return demoData();

  const params = new URLSearchParams(window.location.search);
  let token = getOwnerToken();
  if (!token && params.get(OWNER_LOGIN_QUERY_PARAM) === "1") token = await openOwnerLoginModal();
  if (!token) return demoData();

  try {
    const response = await fetchWithColdStartRetry(`${OWNER_CABINET_API_URL}/dashboard`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (response.status === 401) {
      try { localStorage.removeItem(OWNER_TOKEN_STORAGE_KEY); } catch {}
      return unavailableLiveData();
    }
    if (!response.ok) return unavailableLiveData();
    const payload = await response.json();
    if (!payload || !payload.meta || payload.meta.source !== "live") return unavailableLiveData();
    return normalizeLiveDashboardTimestamps(payload);
  } catch {
    return unavailableLiveData();
  }
}

/** Живой API отдаёт время без явной зоны (см. normalizeApiTimestamp) —
 *  нормализуем все даты из /dashboard сразу при получении, один раз,
 *  а не в каждом месте рендера по отдельности. */
function normalizeLiveDashboardTimestamps(payload) {
  return {
    ...payload,
    ownerRequests: (payload.ownerRequests || []).map((r) => ({
      ...r,
      createdAt: normalizeApiTimestamp(r.createdAt),
      answeredAt: r.answeredAt ? normalizeApiTimestamp(r.answeredAt) : r.answeredAt,
    })),
    events: (payload.events || []).map((e) => ({ ...e, time: normalizeApiTimestamp(e.time) })),
  };
}

/**
 * Растущий счётчик запросов /dashboard — общий для ВСЕХ путей, которые
 * его перезапрашивают (автообновление, ручное обновление, вход
 * владельца, Принять/Отклонить). Render может отвечать медленно
 * (холодный старт, до API_RETRY_TIMEOUT_MS), поэтому запросы могут
 * завершаться не в том порядке, в котором были начаты: например,
 * фоновое автообновление уходит в сеть, затем владелец нажимает
 * «Принять» (свой собственный, более новый /dashboard запрос
 * следом), а старое медленное автообновление отвечает ПОСЛЕ него —
 * без этой защиты его устаревший ответ применился бы последним и
 * визуально "откатил" бы только что принятое решение обратно
 * (наблюдалось как "Принять как будто ничего не делает" и как
 * произвольные скачки/сбросы рабочего времени, если ответ разошёлся
 * со start/stop). Применяется только результат САМОГО НОВОГО из уже
 * начатых запросов — более старый ответ, пришедший позже, тихо
 * отбрасывается.
 */
let dashboardFetchSeq = 0;

/** Возвращает свежие данные, если за время ожидания не был запущен более
 *  новый запрос /dashboard (см. dashboardFetchSeq), иначе null — вызывающий
 *  код не должен в этом случае применять результат. */
async function loadAndApplyDashboardData() {
  const seq = ++dashboardFetchSeq;
  const fresh = await loadData();
  if (seq !== dashboardFetchSeq) return null;
  state.data = fresh;
  return fresh;
}

/* =========================================================
   2. СОСТОЯНИЕ ЭКРАНА
   ========================================================= */

const state = {
  data: null,
  eventsFilterDate: null, // YYYY-MM-DD, выставляется в init()
  eventsExpanded: false, // "Показать ещё" / "Свернуть" — без лишнего API-запроса
  isMutating: false, // true во время Принять/Отклонить — блокирует автообновление
  requestsPanelOpen: false,
  workTime: {
    active: false,
    sessionId: null,
    startedAtMs: null,
    // Значения с сервера на момент snapshotAtMs — источник истины.
    // Пока сессия активна, при рендере к ним прибавляется время,
    // прошедшее с snapshotAtMs (см. computeDisplayedWorkTimeTotals),
    // но сам totals никогда не мутируется тикером — это исключает
    // двойное прибавление при каждом автообновлении.
    totals: { today: null, week: null, month: null, custom: null },
    snapshotAtMs: null,
    period: "today",
    customFrom: null,
    customTo: null,
    lastUpdatedAt: null,
    unavailable: false,
    busy: false,
  },
  notifications: {
    // not_connected | connected | denied | error | unsupported | ios_not_installed
    status: "not_connected",
    busy: false,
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

/**
 * Живой API (Render/Postgres) может отдавать время в нескольких текстовых
 * формах — все встречались на практике у Postgres/psycopg в зависимости
 * от того, `timestamp` это или `timestamptz` и как именно сериализатор
 * привёл datetime в строку:
 *   - "YYYY-MM-DD HH:MM:SS[.ffffff]"           — без зоны вообще (naive,
 *     но реальное UTC — см. ниже);
 *   - "YYYY-MM-DD HH:MM:SS[.ffffff]+HH:MM"     — пробел вместо "T", но
 *     зона уже указана (типичный вывод Python `str(aware_datetime)`);
 *   - "...+HH" (без минут смещения)            — текстовый вывод Postgres
 *     для смещения без остатка минут (например ровно "+00");
 *   - "YYYY-MM-DDTHH:MM:SS[.ffffff]Z"/"...+HH:MM" — уже полный ISO-8601.
 *
 * Из этих форм строго RFC3339 (который одинаково понимают все браузеры)
 * только последняя. Chrome/V8 достаточно снисходителен и принимает
 * почти все варианты выше — САМАЯ частая причина "Invalid Date", которая
 * проявляется только на iPhone: Safari требует ровно "T" между датой и
 * временем И полное смещение "+HH:MM", даже когда зона technically уже
 * присутствует. Раньше эта функция при УЖЕ присутствующей зоне
 * возвращала строку как есть, не трогая разделитель "пробел/T" — этого
 * было достаточно для Chrome, но не для Safari. Приводим строку к
 * строгому виду безусловно, а не только когда зона отсутствует; никакие
 * фиксированные смещения не считаются — только форма записи меняется,
 * дальше все смещения (в т.ч. переход на летнее/зимнее время) считает
 * сам Date/Intl.
 */
function normalizeApiTimestamp(raw) {
  if (!raw || typeof raw !== "string") return raw;

  // "YYYY-MM-DD HH:MM:SS" -> "YYYY-MM-DDTHH:MM:SS" — Safari, в отличие
  // от Chrome, не принимает пробел как разделитель даты/времени, даже
  // когда следом идёт корректное смещение зоны.
  const value = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(raw) ? raw.replace(" ", "T") : raw;

  // Полное смещение "+HH:MM"/"-HH:MM" или "Z" в конце строки — зона уже
  // валидна как есть.
  if (/[Zz]$/.test(value) || /[+-]\d{2}:\d{2}$/.test(value)) return value;

  // Смещение без минут ("+00" вместо "+00:00") — реальный текстовый вывод
  // Postgres для нулевого остатка минут, но не полный ±HH:MM, который
  // требует строгий парсер Safari — достраиваем ":00".
  if (/[+-]\d{2}$/.test(value)) return `${value}:00`;

  // Зоны нет вообще — по документированному контракту API это реальное
  // UTC, просто без явной пометки.
  return `${value}Z`;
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
    // Коммуникатор уже открывается через отдельную плавающую кнопку чата
    // (см. handleCommunicatorChatClick) — не дублируем вторую кнопку запуска
    // на его карточке, чтобы не трогать уже рабочее поведение без нужды.
    const showLaunchButton = ws.id !== "communicator";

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
          <div class="workspace-card__footer-actions">
            <button type="button" class="btn btn--small" data-action="workspace-detail" data-id="${ws.id}">Подробнее</button>
            ${showLaunchButton ? `<button type="button" class="btn btn--small" data-action="workspace-launch" data-id="${ws.id}">Открыть</button>` : ""}
          </div>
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
  const visible = state.eventsExpanded ? dayEvents : dayEvents.slice(0, EVENTS_INITIAL_COUNT);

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
  // Кнопка нужна, только если есть что скрывать — сворачивать/разворачивать
  // список из 4 или меньше событий незачем.
  showMoreBtn.classList.toggle("hidden", dayEvents.length <= EVENTS_INITIAL_COUNT);
  showMoreBtn.textContent = state.eventsExpanded ? "Свернуть" : "Показать ещё";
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
  const loginPrompt = document.getElementById("workTimeLoginPrompt");

  if (!hasOwnerToken()) {
    body.classList.add("hidden");
    unavailable.classList.add("hidden");
    loginPrompt.classList.remove("hidden");
    return;
  }
  loginPrompt.classList.add("hidden");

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

  const displayed = computeDisplayedWorkTimeTotals();
  document.getElementById("workTimeTotalToday").textContent = formatDurationSeconds(displayed.today);
  document.getElementById("workTimeTotalWeek").textContent = formatDurationSeconds(displayed.week);
  document.getElementById("workTimeTotalMonth").textContent = formatDurationSeconds(displayed.month);

  const customResult = document.getElementById("workTimeCustomResult");
  if (state.workTime.period === "custom" && displayed.custom != null) {
    document.getElementById("workTimeCustomValue").textContent = formatDurationSeconds(displayed.custom);
    customResult.classList.remove("hidden");
  } else {
    customResult.classList.add("hidden");
  }

  document.getElementById("workTimeUpdated").textContent = state.workTime.lastUpdatedAt
    ? `Обновлено: ${formatTime(state.workTime.lastUpdatedAt)}`
    : "Обновлено: —";
}

/** "Сегодня" входит в выбранный владельцем произвольный период? Только
 *  тогда живой прирост имеет смысл прибавлять и к custom-итогу. */
function isTodayWithinCustomRange() {
  if (!state.workTime.customFrom || !state.workTime.customTo) return false;
  const today = toDateInputValue(new Date());
  return today >= state.workTime.customFrom && today <= state.workTime.customTo;
}

/**
 * Возвращает totals для отображения: серверный snapshot + (если сессия
 * ACTIVE) секунды, прошедшие с момента получения этого snapshot. Сам
 * state.workTime.totals никогда не мутируется здесь — каждый вызов
 * вычисляет заново от одной и той же базы, поэтому автообновление
 * (которое просто заменяет snapshot целиком) не может прибавить время
 * дважды.
 */
function computeDisplayedWorkTimeTotals() {
  const totals = { ...state.workTime.totals };
  if (!state.workTime.active || state.workTime.snapshotAtMs == null) return totals;

  const elapsedSinceSnapshot = Math.max(0, Math.floor((Date.now() - state.workTime.snapshotAtMs) / 1000));
  if (totals.today != null) totals.today += elapsedSinceSnapshot;
  if (totals.week != null) totals.week += elapsedSinceSnapshot;
  if (totals.month != null) totals.month += elapsedSinceSnapshot;
  if (totals.custom != null && isTodayWithinCustomRange()) totals.custom += elapsedSinceSnapshot;
  return totals;
}

function workTimeSummaryUrl() {
  const p = state.workTime.period;
  if (p === "custom" && state.workTime.customFrom && state.workTime.customTo) {
    return `${WORK_SESSIONS_SUMMARY_URL}?from=${state.workTime.customFrom}&to=${state.workTime.customTo}`;
  }
  return `${WORK_SESSIONS_SUMMARY_URL}?period=${p === "custom" ? "today" : p}`;
}

// Тот же принцип, что dashboardFetchSeq (см. выше) — свой отдельный
// счётчик, потому что /work-sessions/summary запрашивается по своему
// собственному расписанию (не всегда вместе с /dashboard). Без этой
// защиты старый, но медленнее ответивший запрос (например, после
// холодного старта Render) мог применить свой более старый snapshot
// ПОСЛЕ уже применённого свежего — именно так выглядело "Today
// увеличивается, а потом сбрасывается".
let workTimeFetchSeq = 0;

async function fetchWorkTimeSummary() {
  if (!isOwnerMode()) return;
  const token = getOwnerToken();
  if (!token) return;

  const seq = ++workTimeFetchSeq;
  try {
    const response = await fetch(workTimeSummaryUrl(), { headers: apiHeaders(token) });
    if (seq !== workTimeFetchSeq) return; // superseded by a newer work-time request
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
    if (seq !== workTimeFetchSeq) return; // superseded while awaiting response.json()
    state.workTime.unavailable = false;
    // Новый snapshot целиком заменяет старый + фиксируем момент получения —
    // именно от него renderWorkTime() потом отсчитывает живой прирост.
    // Ничего не прибавляется здесь "поверх" старых значений, поэтому
    // повторный вызов (в т.ч. из автообновления) не может задвоить время.
    state.workTime.totals = {
      today: payload.today_seconds ?? payload.today ?? null,
      week: payload.week_seconds ?? payload.week ?? null,
      month: payload.month_seconds ?? payload.month ?? null,
      // Живой API называет это поле custom_seconds (наш эталон ожидал
      // period_seconds) — читаем оба варианта имени, чтобы не зависеть
      // от того, какое имя реально пришло.
      custom: payload.custom_seconds ?? payload.period_seconds ?? null,
    };
    state.workTime.snapshotAtMs = Date.now();
    if (payload.active_session) {
      state.workTime.active = true;
      state.workTime.sessionId = payload.active_session.id;
      // Живой API отдаёт started_at без явной зоны (UTC) — обязательно
      // нормализовать, иначе сессия "стартует" на +2/+1 часа вперёд.
      state.workTime.startedAtMs = new Date(normalizeApiTimestamp(payload.active_session.started_at)).getTime();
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
  document.getElementById("workTimeLoginBtn").addEventListener("click", handleOwnerLoginButtonClick);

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

/* ---------------------- Очередь задач ----------------------
   Сознательно НЕ подключена к API. Очередь задач принадлежит Core и
   рабочей памяти Коммуникатора (архитектурное решение владельца) — Кабинет
   не заводит собственное хранилище/зеркало до утверждения контракта
   синхронизации. Экран всегда честно показывает это, без сетевых
   запросов и без демонстрационных данных. */

function renderTaskQueue() {
  document.getElementById("taskQueueList").innerHTML = "";
  document.getElementById("taskQueueEmpty").classList.add("hidden");

  const unavailable = document.getElementById("taskQueueUnavailable");
  unavailable.textContent = "Источник задач пока не подключён.";
  unavailable.classList.remove("hidden");
}

/* ---------------------- Уведомления ----------------------
   Разрешение запрашивается ТОЛЬКО по явному нажатию (handleNotificationsAction).
   refreshNotificationsState() при загрузке страницы только читает текущее
   состояние (Notification.permission, существующую подписку) — ни то, ни
   другое не показывает системный запрос браузера. */

function isPushSupported() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

function renderNotificationsSetting() {
  const section = document.getElementById("notificationsSetting");
  section.classList.remove("hidden");

  const statusEl = document.getElementById("notificationsStatus");
  const btn = document.getElementById("notificationsActionBtn");
  const loginBtn = document.getElementById("notificationsLoginBtn");
  const hint = document.getElementById("notificationsHint");

  statusEl.className = "notifications-setting__status";
  hint.classList.add("hidden");

  if (!hasOwnerToken()) {
    statusEl.textContent = "Не подключены";
    btn.classList.add("hidden");
    loginBtn.classList.remove("hidden");
    return;
  }
  loginBtn.classList.add("hidden");
  btn.classList.remove("hidden");
  btn.disabled = state.notifications.busy;

  switch (state.notifications.status) {
    case "connected":
      statusEl.textContent = "Подключены";
      statusEl.classList.add("notifications-setting__status--connected");
      btn.textContent = "Отключить уведомления";
      break;
    case "denied":
      statusEl.textContent = "Запрещены в настройках телефона";
      statusEl.classList.add("notifications-setting__status--denied");
      btn.classList.add("hidden");
      break;
    case "error":
      statusEl.textContent = "Ошибка подключения";
      statusEl.classList.add("notifications-setting__status--error");
      btn.textContent = "Повторить";
      break;
    case "unsupported":
      statusEl.textContent = "Не подключены";
      btn.classList.add("hidden");
      hint.textContent = "Push-уведомления не поддерживаются этим браузером.";
      hint.classList.remove("hidden");
      break;
    case "ios_not_installed":
      statusEl.textContent = "Не подключены";
      btn.classList.add("hidden");
      hint.textContent = "Для уведомлений установите Кабинет на экран «Домой».";
      hint.classList.remove("hidden");
      break;
    default:
      statusEl.textContent = "Не подключены";
      btn.textContent = "Разрешить уведомления";
  }
}

/** Только чтение текущего состояния — не показывает системный запрос разрешения. */
async function refreshNotificationsState() {
  if (!hasOwnerToken()) {
    renderNotificationsSetting();
    return;
  }

  if (!isPushSupported()) {
    state.notifications.status = "unsupported";
    renderNotificationsSetting();
    return;
  }

  if (isIosDevice() && !isStandaloneDisplay()) {
    state.notifications.status = "ios_not_installed";
    renderNotificationsSetting();
    return;
  }

  if (Notification.permission === "denied") {
    state.notifications.status = "denied";
    renderNotificationsSetting();
    return;
  }

  if (Notification.permission !== "granted") {
    state.notifications.status = "not_connected";
    renderNotificationsSetting();
    return;
  }

  try {
    const reg = await navigator.serviceWorker.ready;
    const subscription = await reg.pushManager.getSubscription();
    if (subscription) {
      state.notifications.status = "connected";
      // Идемпотентная переотправка — переживает pushsubscriptionchange,
      // для которого у service worker'а нет доступа к OWNER_TOKEN
      // (см. комментарий в service-worker.js и PUSH_API_SPEC.md).
      syncPushSubscriptionToServer(subscription);
    } else {
      state.notifications.status = "not_connected";
    }
  } catch {
    state.notifications.status = "error";
  }
  renderNotificationsSetting();
}

/** Никогда не логирует subscription/endpoint/ключи — только success/failure. */
async function syncPushSubscriptionToServer(subscription) {
  const token = getOwnerToken();
  if (!token) return false;
  try {
    const json = subscription.toJSON();
    const response = await fetch(PUSH_SUBSCRIPTIONS_URL, {
      method: "POST",
      headers: apiHeaders(token),
      body: JSON.stringify({
        endpoint: json.endpoint,
        keys: json.keys,
        user_agent: navigator.userAgent,
        device_name: "Кабинет владельца",
      }),
    });
    if (!response.ok) return false;
    const body = await response.json();
    if (body && body.subscription_id) {
      try { sessionStorage.setItem(PUSH_SUBSCRIPTION_ID_KEY, body.subscription_id); } catch {}
    }
    return true;
  } catch {
    return false;
  }
}

async function subscribeToPush() {
  const token = getOwnerToken();
  if (!token) {
    state.notifications.status = "error";
    return;
  }

  try {
    const reg = await navigator.serviceWorker.ready;

    const configResponse = await fetch(PUSH_CONFIG_URL, { headers: apiHeaders(token) });
    if (!configResponse.ok) {
      state.notifications.status = "error";
      return;
    }
    const config = await configResponse.json();
    if (!config.vapid_public_key) {
      state.notifications.status = "error";
      return;
    }

    let subscription = await reg.pushManager.getSubscription();
    if (!subscription) {
      subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(config.vapid_public_key),
      });
    }

    const synced = await syncPushSubscriptionToServer(subscription);
    state.notifications.status = synced ? "connected" : "error";
  } catch {
    state.notifications.status = "error";
  }
}

async function unsubscribeFromPush() {
  const token = getOwnerToken();
  try {
    const reg = await navigator.serviceWorker.ready;
    const subscription = await reg.pushManager.getSubscription();
    let subscriptionId = null;
    try { subscriptionId = sessionStorage.getItem(PUSH_SUBSCRIPTION_ID_KEY); } catch {}

    if (token && subscriptionId) {
      await fetch(`${PUSH_SUBSCRIPTIONS_URL}/${subscriptionId}`, {
        method: "DELETE",
        headers: apiHeaders(token),
      }).catch(() => {});
    }
    if (subscription) await subscription.unsubscribe().catch(() => {});
    try { sessionStorage.removeItem(PUSH_SUBSCRIPTION_ID_KEY); } catch {}
    state.notifications.status = "not_connected";
  } catch {
    state.notifications.status = "error";
  }
}

async function handleNotificationsAction() {
  if (state.notifications.busy) return;

  if (state.notifications.status === "connected") {
    state.notifications.busy = true;
    renderNotificationsSetting();
    await unsubscribeFromPush();
    state.notifications.busy = false;
    renderNotificationsSetting();
    return;
  }

  // "not_connected" или "error" — единственные состояния, где кнопка видна
  // и может привести к запросу разрешения. Запрос — только здесь, по клику.
  state.notifications.busy = true;
  renderNotificationsSetting();
  try {
    const permission = await Notification.requestPermission();
    if (permission === "denied") {
      state.notifications.status = "denied";
    } else if (permission !== "granted") {
      state.notifications.status = "not_connected";
    } else {
      await subscribeToPush();
    }
  } catch {
    state.notifications.status = "error";
  } finally {
    state.notifications.busy = false;
    renderNotificationsSetting();
  }
}

/* ---------------------- Deep-link на конкретный запрос ---------------------- */

/** Убирает request_id из адресной строки сразу, независимо от результата —
 *  обновление страницы не должно открывать этот запрос повторно. */
function stripRequestIdFromUrl() {
  const params = new URLSearchParams(window.location.search);
  params.delete(REQUEST_ID_QUERY_PARAM);
  const query = params.toString();
  const newUrl = window.location.pathname + (query ? `?${query}` : "") + window.location.hash;
  window.history.replaceState({}, "", newUrl);
}

function handleRequestDeepLink() {
  const params = new URLSearchParams(window.location.search);
  const requestId = params.get(REQUEST_ID_QUERY_PARAM);
  if (!requestId) return;

  stripRequestIdFromUrl();

  // Демонstrационный запрос никогда не должен подменять собой открытие
  // настоящего request_id из push-уведомления.
  if (state.data.meta.source !== "live") {
    openModal("Запрос недоступен", `<p>Этот запрос уже обработан или недоступен.</p>`, null);
    return;
  }

  const req = state.data.ownerRequests.find((r) => r.id === requestId);
  if (!req || req.status !== "ASK") {
    openModal("Запрос недоступен", `<p>Этот запрос уже обработан или недоступен.</p>`, null);
    return;
  }

  openModal("Требуется моё решение", buildOwnerRequestCardHtml(req), "requests");
}

/* =========================================================
   4. ОБРАБОТЧИКИ И PWA
   ========================================================= */

/** Общая точка обновления данных дашборда — используется и вручную, и автоматически.
 *  Не сбрасывает выбранную дату событий и раскрытые блоки. */
async function refreshDashboardData() {
  if (state.isMutating) return;
  try {
    const fresh = await loadAndApplyDashboardData();
    if (!fresh) return; // superseded by a newer /dashboard request — nothing to apply here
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

    // Любой ПОЛУЧЕННЫЙ ответ — определённый результат сервера именно для
    // этого operation_id. Раньше ключ чистился только на ok/409, поэтому
    // при любом другом статусе он "залипал" в sessionStorage — повторное
    // нажатие переиспользовало тот же operation_id, и если первая попытка
    // на самом деле уже прошла на сервере, повтор с тем же ID мог упереться
    // в 409, хотя запись уже была ACCEPTED/REJECTED. Теперь ключ чистится
    // при ЛЮБОМ ответе сервера — новый клик получит новый operation_id.
    try { sessionStorage.removeItem(operation.key); } catch {}

    if (response.ok) {
      const body = await response.json().catch(() => null);
      return { ok: true, status: body && body.status };
    }
    if (response.status === 409) {
      return { ok: false, reason: "state_conflict" };
    }
    if (response.status === 401) {
      try { localStorage.removeItem(OWNER_TOKEN_STORAGE_KEY); } catch {}
      return { ok: false, reason: "unauthorized" };
    }
    return { ok: false, reason: "network" };
  } catch {
    // Настоящий сетевой сбой — ответ от сервера не получен вообще.
    // operation_id сознательно НЕ чистится: повтор с тем же ID безопасен
    // (сервер идемпотентен по operation_id) и не создаст дубль.
    return { ok: false, reason: "network" };
  }
}

function showOwnerAnswerError(reason) {
  const messages = {
    unauthorized: "Ключ владельца недействителен. Откройте кабинет по ссылке владельца и введите ключ заново.",
    network: "Решение не сохранено. Проверьте соединение и повторите.",
  };
  openModal("Решение не сохранено", `<p>${messages[reason] || "Неизвестная ошибка."}</p>`, null);
}

let answerToastTimer = null;

/** Ненавязчивое подтверждение — не требует закрытия, в отличие от модалки
 *  с ошибкой. Не перекрывает синхронизацию наверху: отдельный элемент. */
function showAnswerToast(message) {
  const el = document.getElementById("answerToast");
  el.textContent = message;
  el.classList.remove("hidden");
  if (answerToastTimer) clearTimeout(answerToastTimer);
  answerToastTimer = setTimeout(() => el.classList.add("hidden"), 3000);
}

async function handleOwnerRequestAnswer(id, answer) {
  state.isMutating = true;
  try {
    if (state.data.meta.source === "live") {
      const result = await submitOwnerAnswer(id, answer);

      if (result.ok) {
        showAnswerToast(answer === "ACCEPTED" ? "Решение принято" : "Запрос отклонён");
      } else if (result.reason === "state_conflict") {
        // Запрос уже обработан (кем-то/чем-то раньше) — это не ошибка,
        // а рассинхронизация с реальностью. Синхронизируем экран, а не
        // пугаем владельца формулировкой "не сохранено".
        showAnswerToast("Запрос уже был обработан");
      } else {
        // Настоящая сетевая/серверная ошибка — карточку не трогаем,
        // dashboard не перезапрашиваем, ответ не считаем состоявшимся.
        showOwnerAnswerError(result.reason);
        return;
      }

      // И для успеха, и для state_conflict — сверяемся с реальным
      // состоянием сервера немедленно, без перезагрузки страницы. Идёт
      // через loadAndApplyDashboardData(), а не напрямую loadData(): это
      // делает данный запрос НОВЕЙШИМ в общей очереди /dashboard-запросов,
      // поэтому более старое, но медленнее ответившее фоновое автообновление
      // не может прийти следом и откатить только что принятое решение назад.
      await loadAndApplyDashboardData();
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
    showAnswerToast(answer === "ACCEPTED" ? "Решение принято" : "Запрос отклонён");
    renderAll();
  } finally {
    state.isMutating = false;
  }
}

function handleCommunicatorChatClick() {
  handleWorkspaceLaunchClick("communicator");
}

/**
 * Общий обработчик запуска любой из трёх рабочих зон — единая точка входа
 * поверх WORKSPACE_LAUNCH_URLS. Открывает новую вкладку (то же поведение,
 * что уже было у Коммуникатора, — намеренно оставлено единым для всех
 * трёх, а не выбрано отдельно под каждую зону) с обычным tap/click, без
 * какой-либо симуляции клавиатуры — работает одинаково в установленном
 * PWA и в обычном мобильном браузере. Если ссылка для зоны ещё не
 * подключена (пустая строка в карте), показывает то же самое честное
 * "ещё не подключено" состояние, что раньше было только у Коммуникатора,
 * вместо того чтобы открывать пустую/битую вкладку.
 */
function handleWorkspaceLaunchClick(id) {
  const meta = WORKSPACE_META[id];
  const url = WORKSPACE_LAUNCH_URLS[id];
  if (!url) {
    openModal(
      meta ? meta.name : id,
      `<p>Ссылка для этой рабочей зоны ещё не подключена.</p>`,
      null
    );
    return;
  }
  window.open(url, "_blank", "noopener");
}

function setupEventListeners() {
  document.getElementById("refreshBtn").addEventListener("click", handleManualRefresh);
  document.getElementById("topbarRequestsBtn").addEventListener("click", openOwnerRequestsPanel);
  document.getElementById("ownerRequestsRow").addEventListener("click", openOwnerRequestsPanel);

  document.getElementById("eventsDateFilter").addEventListener("change", (e) => {
    state.eventsFilterDate = e.target.value;
    state.eventsExpanded = false;
    renderEvents();
  });

  document.getElementById("showMoreEventsBtn").addEventListener("click", () => {
    // Переключатель, без сетевых запросов — все события уже загружены,
    // просто меняем, сколько из них показывать.
    state.eventsExpanded = !state.eventsExpanded;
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
      case "workspace-launch":
        handleWorkspaceLaunchClick(id);
        break;
    }
  });

  setupWorkTimeControls();

  document.getElementById("notificationsActionBtn").addEventListener("click", handleNotificationsAction);
  document.getElementById("notificationsLoginBtn").addEventListener("click", handleOwnerLoginButtonClick);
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

  await loadAndApplyDashboardData();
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
  }

  renderNotificationsSetting();
  if (hasOwnerToken()) {
    refreshNotificationsState();
  }

  handleRequestDeepLink();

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
