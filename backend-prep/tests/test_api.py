"""
Локальные автоматические тесты Owner Cabinet API.

Работают ПОЛНОСТЬЮ локально против SqliteRepository (временный файл),
без единого обращения к настоящему Neon. unittest + stdlib threading/http —
новых зависимостей, кроме уже нужного Flask, не требуется.

Запуск:
    python tests/test_api.py
"""

from __future__ import annotations

import gc
import os
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import uuid

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "api"))

AGENT_TOKEN = "test-agent-token"
OWNER_TOKEN = "test-owner-token"


class OwnerCabinetApiTests(unittest.TestCase):
    def setUp(self):
        self.db_fd, self.db_path = tempfile.mkstemp(suffix=".sqlite3")
        os.environ["OWNER_CABINET_SQLITE_PATH"] = self.db_path
        os.environ["AGENT_TOKEN"] = AGENT_TOKEN
        os.environ["OWNER_TOKEN"] = OWNER_TOKEN
        os.environ.pop("DATABASE_URL", None)
        # GITHUB_RUN_ID больше не участвует в формуле operation_id вообще —
        # но на всякий случай убеждаемся, что его нет в окружении теста,
        # чтобы случайно не доказать детерминизм тем, что он просто не менялся.
        os.environ.pop("GITHUB_RUN_ID", None)

        for mod in ("app", "repository", "auth", "identity"):
            sys.modules.pop(mod, None)
        import app as app_module

        self.app_module = app_module
        self.client = app_module.app.test_client()

    def tearDown(self):
        os.close(self.db_fd)
        gc.collect()
        try:
            os.unlink(self.db_path)
        except PermissionError:
            pass

    def _agent_headers(self):
        return {"Authorization": f"Bearer {AGENT_TOKEN}"}

    def _owner_headers(self):
        return {"Authorization": f"Bearer {OWNER_TOKEN}"}

    def _create(
        self,
        project_id="connect",
        task_id="task-001",
        human_request_id="q1",
        source="oleg",
        summary="Тестовый запрос",
    ):
        return self.client.post(
            "/owner-requests",
            json={
                "project_id": project_id,
                "task_id": task_id,
                "human_request_id": human_request_id,
                "source": source,
                "project": "Communicator",
                "summary": summary,
                "detail": "Подробности теста",
            },
            headers=self._agent_headers(),
        )

    # ---------------------------------------------------------------

    def test_1_create_request(self):
        resp = self._create()
        self.assertEqual(resp.status_code, 201)
        body = resp.get_json()
        self.assertIn("request_id", body)
        self.assertEqual(body["status"], "ASK")
        self.assertIn("operation_id", body)

    def test_2_repeat_same_identity_returns_same_request_id(self):
        first = self._create(project_id="connect", task_id="task-A", human_request_id="q1")
        second = self._create(project_id="connect", task_id="task-A", human_request_id="q1")

        self.assertEqual(first.status_code, 201)
        self.assertEqual(second.status_code, 200)  # переигровка, не 201
        self.assertEqual(first.get_json()["request_id"], second.get_json()["request_id"])
        self.assertEqual(first.get_json()["operation_id"], second.get_json()["operation_id"])

        dashboard = self.client.get("/dashboard", headers=self._owner_headers()).get_json()
        matching = [r for r in dashboard["ownerRequests"] if r["id"] == first.get_json()["request_id"]]
        self.assertEqual(len(matching), 1, "повтор одной и той же тройки ID не должен создавать вторую запись")

    def test_3_dashboard_shows_active_request(self):
        created = self._create(summary="Уникальный вопрос для проверки dashboard").get_json()
        dashboard = self.client.get("/dashboard", headers=self._owner_headers()).get_json()

        ids = [r["id"] for r in dashboard["ownerRequests"]]
        self.assertIn(created["request_id"], ids)
        self.assertEqual(len(dashboard["workspaces"]), 3)

    def test_4_accept_request(self):
        created = self._create().get_json()
        resp = self.client.post(
            f"/owner-requests/{created['request_id']}/answer",
            json={"answer": "ACCEPTED", "operation_id": str(uuid.uuid4())},
            headers=self._owner_headers(),
        )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.get_json()["status"], "ACCEPTED")

        check = self.client.get(
            f"/owner-requests/{created['request_id']}", headers=self._agent_headers()
        ).get_json()
        self.assertEqual(check["owner_answer"], "ACCEPTED")
        self.assertIsNotNone(check["answered_at"])

    def test_5_reject_request(self):
        created = self._create().get_json()
        resp = self.client.post(
            f"/owner-requests/{created['request_id']}/answer",
            json={"answer": "REJECTED", "operation_id": str(uuid.uuid4())},
            headers=self._owner_headers(),
        )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.get_json()["status"], "REJECTED")

    def test_6_repeat_answer_returns_409_state_conflict(self):
        created = self._create().get_json()
        first = self.client.post(
            f"/owner-requests/{created['request_id']}/answer",
            json={"answer": "ACCEPTED", "operation_id": str(uuid.uuid4())},
            headers=self._owner_headers(),
        )
        second = self.client.post(
            f"/owner-requests/{created['request_id']}/answer",
            json={"answer": "REJECTED", "operation_id": str(uuid.uuid4())},
            headers=self._owner_headers(),
        )
        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 409)
        self.assertEqual(second.get_json()["error"], "STATE_CONFLICT")

        check = self.client.get(
            f"/owner-requests/{created['request_id']}", headers=self._agent_headers()
        ).get_json()
        self.assertEqual(check["status"], "ACCEPTED")

    def test_7_missing_or_unknown_token_returns_401(self):
        resp_none = self.client.get("/dashboard")
        self.assertEqual(resp_none.status_code, 401)

        resp_unknown = self.client.get("/dashboard", headers={"Authorization": "Bearer neverright"})
        self.assertEqual(resp_unknown.status_code, 401)

        resp_create_none = self.client.post(
            "/owner-requests",
            json={
                "project_id": "connect",
                "task_id": "t",
                "human_request_id": "q1",
                "source": "oleg",
                "project": "p",
                "summary": "s",
            },
        )
        self.assertEqual(resp_create_none.status_code, 401)

    def test_8_valid_token_wrong_role_returns_403(self):
        resp_dashboard_with_agent = self.client.get("/dashboard", headers=self._agent_headers())
        self.assertEqual(resp_dashboard_with_agent.status_code, 403)

        created = self._create().get_json()
        resp_answer_with_agent = self.client.post(
            f"/owner-requests/{created['request_id']}/answer",
            json={"answer": "ACCEPTED", "operation_id": str(uuid.uuid4())},
            headers=self._agent_headers(),
        )
        self.assertEqual(resp_answer_with_agent.status_code, 403)

        resp_create_with_owner = self.client.post(
            "/owner-requests",
            json={
                "project_id": "connect",
                "task_id": "t",
                "human_request_id": "q1",
                "source": "oleg",
                "project": "p",
                "summary": "s",
            },
            headers=self._owner_headers(),
        )
        self.assertEqual(resp_create_with_owner.status_code, 403)

        resp_poll_with_owner = self.client.get(
            f"/owner-requests/{created['request_id']}", headers=self._owner_headers()
        )
        self.assertEqual(resp_poll_with_owner.status_code, 403)

    def test_9_cors_allows_only_configured_origin(self):
        allowed = self.client.get(
            "/dashboard",
            headers={**self._owner_headers(), "Origin": "https://vistalt24.github.io"},
        )
        self.assertEqual(allowed.headers.get("Access-Control-Allow-Origin"), "https://vistalt24.github.io")

        blocked = self.client.get(
            "/dashboard",
            headers={**self._owner_headers(), "Origin": "https://evil.example.com"},
        )
        self.assertIsNone(blocked.headers.get("Access-Control-Allow-Origin"))

        preflight = self.client.open(
            f"/owner-requests/{uuid.uuid4()}/answer",
            method="OPTIONS",
            headers={"Origin": "https://vistalt24.github.io"},
        )
        self.assertEqual(preflight.status_code, 204)
        self.assertEqual(preflight.headers.get("Access-Control-Allow-Origin"), "https://vistalt24.github.io")

    def test_10_summary_and_detail_length_limits(self):
        too_long_summary = self.client.post(
            "/owner-requests",
            json={
                "project_id": "connect",
                "task_id": "t",
                "human_request_id": "q1",
                "source": "oleg",
                "project": "p",
                "summary": "x" * 301,
            },
            headers=self._agent_headers(),
        )
        self.assertEqual(too_long_summary.status_code, 400)
        self.assertEqual(too_long_summary.get_json()["error"], "summary_too_long")

        too_long_detail = self.client.post(
            "/owner-requests",
            json={
                "project_id": "connect",
                "task_id": "t",
                "human_request_id": "q2",
                "source": "oleg",
                "project": "p",
                "summary": "ок",
                "detail": "y" * 4001,
            },
            headers=self._agent_headers(),
        )
        self.assertEqual(too_long_detail.status_code, 400)
        self.assertEqual(too_long_detail.get_json()["error"], "detail_too_long")

    def test_11_repeat_after_new_workflow_run_same_ids(self):
        """
        GITHUB_RUN_ID больше не участвует в формуле вообще. Имитируем
        "новый прогон workflow" тем, что окружение между двумя вызовами
        меняется (как в реальности отличался бы GITHUB_RUN_ID), но
        project_id/task_id/human_request_id — те же самые, что и должно
        быть, если это повтор той же самой задачи/вопроса. operation_id
        и request_id обязаны совпасть.
        """
        first = self._create(project_id="connect", task_id="task-777", human_request_id="q1")
        self.assertEqual(first.status_code, 201)

        # "Новый прогон" — меняем что угодно, кроме трёх обязательных ID.
        os.environ["GITHUB_RUN_ID"] = "some-other-run-12345"
        second = self._create(project_id="connect", task_id="task-777", human_request_id="q1")
        os.environ.pop("GITHUB_RUN_ID", None)

        self.assertEqual(second.status_code, 200)
        self.assertEqual(first.get_json()["request_id"], second.get_json()["request_id"])
        self.assertEqual(first.get_json()["operation_id"], second.get_json()["operation_id"])

    def test_12_two_questions_same_task_different_human_request_id(self):
        first_question = self._create(
            project_id="connect", task_id="task-42", human_request_id="q1", summary="Первый вопрос"
        )
        second_question = self._create(
            project_id="connect", task_id="task-42", human_request_id="q2", summary="Второй вопрос"
        )

        self.assertEqual(first_question.status_code, 201)
        self.assertEqual(second_question.status_code, 201)  # оба — новые записи

        first_body = first_question.get_json()
        second_body = second_question.get_json()

        self.assertNotEqual(first_body["request_id"], second_body["request_id"])
        self.assertNotEqual(first_body["operation_id"], second_body["operation_id"])

        dashboard = self.client.get("/dashboard", headers=self._owner_headers()).get_json()
        ids = {r["id"] for r in dashboard["ownerRequests"]}
        self.assertIn(first_body["request_id"], ids)
        self.assertIn(second_body["request_id"], ids)

    def test_13_manual_run_with_full_ids_works_without_github_context(self):
        """
        Ручной запуск (нет GITHUB_RUN_ID, нет GitHub Actions вообще) —
        но все три обязательных ID переданы явно. Формула не завязана на
        GitHub ни в каком виде, поэтому должно отработать как обычно.
        """
        self.assertNotIn("GITHUB_RUN_ID", os.environ)
        resp = self._create(project_id="connect", task_id="manual-task-1", human_request_id="q1")
        self.assertEqual(resp.status_code, 201)

    def test_14_missing_one_required_id_returns_invalid_task_identity(self):
        base = {
            "project_id": "connect",
            "task_id": "task-x",
            "human_request_id": "q1",
            "source": "oleg",
            "project": "p",
            "summary": "s",
        }

        for missing_field in ("project_id", "task_id", "human_request_id"):
            body = dict(base)
            body[missing_field] = ""  # пусто — как если бы Коммуникатор не передал значение
            resp = self.client.post("/owner-requests", json=body, headers=self._agent_headers())
            self.assertEqual(resp.status_code, 400, f"поле {missing_field} пустое должно быть отклонено")
            self.assertEqual(resp.get_json()["error"], "INVALID_TASK_IDENTITY")

        for missing_field in ("project_id", "task_id", "human_request_id"):
            body = {k: v for k, v in base.items() if k != missing_field}
            resp = self.client.post("/owner-requests", json=body, headers=self._agent_headers())
            self.assertEqual(resp.status_code, 400, f"поле {missing_field} отсутствует полностью")
            self.assertEqual(resp.get_json()["error"], "INVALID_TASK_IDENTITY")

        # Убедиться, что ни одна из отклонённых попыток не создала запись.
        dashboard = self.client.get("/dashboard", headers=self._owner_headers()).get_json()
        self.assertEqual(len(dashboard["ownerRequests"]), 0, "не должно быть ни одной случайно созданной записи")

    def test_15_concurrent_answers_one_wins_one_conflict(self):
        """
        Настоящая конкурентность: реальный HTTP-сервер в фоновом потоке,
        два одновременных POST .../answer на один request_id из двух
        потоков-клиентов. Ровно один должен получить 200, второй — 409
        STATE_CONFLICT (атомарный CAS на уровне БД, не только в Python).
        """
        import json as json_module

        from werkzeug.serving import make_server

        server = make_server("127.0.0.1", 0, self.app_module.app)
        port = server.server_port
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        time.sleep(0.2)

        try:
            created = self._create(summary="Запрос для конкурентного теста").get_json()
            request_id = created["request_id"]

            results = {}

            def send_answer(label: str, answer: str):
                req = urllib.request.Request(
                    f"http://127.0.0.1:{port}/owner-requests/{request_id}/answer",
                    data=json_module.dumps({"answer": answer, "operation_id": str(uuid.uuid4())}).encode(),
                    headers={
                        "Content-Type": "application/json",
                        "Authorization": f"Bearer {OWNER_TOKEN}",
                    },
                    method="POST",
                )
                try:
                    with urllib.request.urlopen(req, timeout=5) as resp:
                        results[label] = (resp.status, json_module.loads(resp.read()))
                except urllib.error.HTTPError as e:
                    results[label] = (e.code, json_module.loads(e.read()))

            t1 = threading.Thread(target=send_answer, args=("A", "ACCEPTED"))
            t2 = threading.Thread(target=send_answer, args=("B", "REJECTED"))
            t1.start()
            t2.start()
            t1.join(timeout=10)
            t2.join(timeout=10)

            statuses = sorted(results[k][0] for k in ("A", "B"))
            self.assertEqual(statuses, [200, 409], f"ожидались коды [200, 409], получены {statuses}")

            conflict_label = "A" if results["A"][0] == 409 else "B"
            self.assertEqual(results[conflict_label][1]["error"], "STATE_CONFLICT")
        finally:
            server.shutdown()
            thread.join(timeout=5)

    # ---------------------------------------------------------------
    # Рабочее время
    # ---------------------------------------------------------------

    def test_16_work_session_start_stop_computes_duration_server_side(self):
        start_resp = self.client.post("/work-sessions/start", headers=self._owner_headers())
        self.assertEqual(start_resp.status_code, 200)
        self.assertIsNotNone(start_resp.get_json()["started_at"])

        time.sleep(1.1)

        stop_resp = self.client.post("/work-sessions/stop", headers=self._owner_headers())
        self.assertEqual(stop_resp.status_code, 200)
        body = stop_resp.get_json()
        self.assertEqual(body["status"], "COMPLETED")
        self.assertGreaterEqual(body["duration_seconds"], 1)

    def test_17_repeated_start_does_not_create_duplicate_active_session(self):
        first = self.client.post("/work-sessions/start", headers=self._owner_headers())
        second = self.client.post("/work-sessions/start", headers=self._owner_headers())
        self.assertEqual(first.get_json()["id"], second.get_json()["id"], "повторный старт должен вернуть ту же сессию")

    def test_18_stop_without_active_session_returns_409_not_error(self):
        resp = self.client.post("/work-sessions/stop", headers=self._owner_headers())
        self.assertEqual(resp.status_code, 409)
        self.assertEqual(resp.get_json()["error"], "no_active_session")

    def test_19_summary_includes_active_session_and_totals(self):
        self.client.post("/work-sessions/start", headers=self._owner_headers())
        resp = self.client.get("/work-sessions/summary?period=today", headers=self._owner_headers())
        self.assertEqual(resp.status_code, 200)
        body = resp.get_json()
        self.assertIsNotNone(body["active_session"])
        self.assertIn("today_seconds", body)
        self.assertIn("week_seconds", body)
        self.assertIn("month_seconds", body)

    def test_20_summary_custom_period_requires_both_dates(self):
        resp = self.client.get("/work-sessions/summary?from=2026-01-01", headers=self._owner_headers())
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(resp.get_json()["error"], "invalid_period")

    def test_21_work_sessions_reject_agent_token(self):
        resp = self.client.post("/work-sessions/start", headers=self._agent_headers())
        self.assertEqual(resp.status_code, 403, "AGENT_TOKEN не должен иметь доступ к рабочему времени владельца")

    # ---------------------------------------------------------------
    # Очередь задач
    # ---------------------------------------------------------------

    def test_22_tasks_empty_state_is_honest_not_demo(self):
        resp = self.client.get("/tasks", headers=self._owner_headers())
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.get_json()["tasks"], [], "пустая очередь должна быть буквально пустой, без вымышленных задач")

    def test_23_tasks_reject_agent_token(self):
        resp = self.client.get("/tasks", headers=self._agent_headers())
        self.assertEqual(resp.status_code, 403)

    # ---------------------------------------------------------------
    # Диагностический флаг событий
    # ---------------------------------------------------------------

    def test_24_diagnostic_request_excluded_from_dashboard_events(self):
        self._create(human_request_id="diag-1", summary="служебная диагностика")
        repo = self.app_module.get_repository()
        repo.mark_diagnostic([repo.list_recent_events_source(limit=1)[0]["request_id"]])

        dashboard = self.client.get("/dashboard", headers=self._owner_headers())
        summaries = [e["text"] for e in dashboard.get_json()["events"]]
        self.assertFalse(
            any("служебная диагностика" in s for s in summaries),
            "диагностическая запись не должна попадать в пользовательскую ленту событий",
        )

    def test_25_diagnostic_request_still_readable_by_agent_for_audit(self):
        create_resp = self._create(human_request_id="diag-2", summary="ещё одна диагностика")
        request_id = create_resp.get_json()["request_id"]
        repo = self.app_module.get_repository()
        repo.mark_diagnostic([request_id])

        # Помеченная запись не удалена — агент по-прежнему может прочитать
        # её напрямую по id (аудит), просто она скрыта из общей ленты.
        get_resp = self.client.get(f"/owner-requests/{request_id}", headers=self._agent_headers())
        self.assertEqual(get_resp.status_code, 200)


if __name__ == "__main__":
    runner = unittest.TextTestRunner(verbosity=2)
    suite = unittest.TestLoader().loadTestsFromTestCase(OwnerCabinetApiTests)
    result = runner.run(suite)
    sys.exit(0 if result.wasSuccessful() else 1)
