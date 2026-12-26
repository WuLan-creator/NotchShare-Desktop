import base64
import json
import re
import struct
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
from threading import Thread
from unittest.mock import patch
from urllib.parse import urlencode
from uuid import uuid4

from server import API, CODE_TTL, HOST, SNAPSHOT_TTL, TASK_TTL, Demo, DemoServer


class ConnectorTest(unittest.TestCase):
    def setUp(self):
        self.now = 1_800_000_000
        self.server = DemoServer(0, Demo(clock=lambda: self.now))
        thread = Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01})
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)
        status, _, page = self.request("GET", "/")
        self.assertEqual(status, 200)
        self.admin_key = re.search(r'name="key" value="([^"]+)"', page).group(1)

    def request(self, method, path, body=None, token=None, **headers):
        if isinstance(body, dict):
            body = json.dumps(body)
            headers["Content-Type"] = "application/json"
        if token is not None:
            headers["Authorization"] = "Bearer " + token
        connection = HTTPConnection(HOST, self.server.server_port, timeout=3)
        try:
            connection.request(method, path, body, headers)
            response = connection.getresponse()
            content = response.read().decode("utf-8")
            if content and response.getheader("Content-Type", "").startswith("application/json"):
                content = json.loads(content)
            return response.status, dict(response.getheaders()), content
        finally:
            connection.close()

    def admin(self, operation, target="", expected=303, **fields):
        data = {"key": self.admin_key, "operation": operation, "target": target, **fields}
        status, headers, body = self.request("POST", "/admin", urlencode(data),
                                             **{"Content-Type": "application/x-www-form-urlencoded"})
        self.assertEqual(status, expected, body)
        if expected == 303:
            self.assertEqual(headers["Location"], "/")

    def code(self):
        page = self.request("GET", "/")[2]
        return re.search(r'id="pairing-code" class="code">([^<]+)', page).group(1)

    def enroll(self, scopes=("status", "tasks"), new=False):
        if new:
            self.admin("issue_code")
        code = self.code()
        status, _, result = self.request("POST", API + "enroll", {"code": code, "scopes": list(scopes)})
        self.assertEqual(status, 200)
        self.assertEqual(result["scopes"], list(scopes))
        return result["token"], code

    def snapshot(self, token, **headers):
        return self.request("GET", API + "snapshot", token=token, **headers)

    def task(self, token, kind):
        self.admin("task", kind)
        return self.snapshot(token)[2]["tasks"][-1]

    def action(self, token, task, request_id=None, **choice):
        body = {"task_id": task["id"], "revision": task["revision"], "request_id": request_id or uuid4().hex}
        return self.request("POST", API + "action", {**body, **choice}, token=token)

    def test_enrollment_and_revocation(self):
        self.assertEqual(self.snapshot(None)[0], 401)
        old = self.code()
        self.now += CODE_TTL
        self.assertEqual(self.request("POST", API + "enroll", {"code": old})[0], 401)
        token, used = self.enroll(new=True)
        self.assertEqual(self.request("POST", API + "enroll", {"code": used})[0], 401)
        self.admin("issue_code")
        current_code = self.code()
        status, _, default = self.request("POST", API + "enroll", {"code": current_code})
        self.assertEqual((status, default["scopes"]), (200, ["status"]))
        self.assertEqual(self.snapshot(token)[0], 200)
        self.admin("revoke", "1")
        self.assertEqual(self.snapshot(token, **{"If-None-Match": "*"})[0], 401)
        self.assertEqual(self.snapshot(default["token"])[0], 200)
        self.assertNotIn(default["token"], self.request("GET", "/")[2])

    def test_status_only_snapshot_and_etag(self):
        read_only, _ = self.enroll(("status",))
        device, _ = self.enroll(new=True)
        status, headers, snapshot = self.snapshot(read_only)
        self.assertEqual((status, snapshot["schema"], snapshot["ttl_seconds"]), (200, "notchshare.site.v2", SNAPSHOT_TTL))
        self.assertTrue(snapshot["observed_at"].endswith("Z"))
        etag = headers["ETag"]
        task = self.task(device, "approval")
        self.assertEqual(self.action(read_only, task, option="approve")[0], 403)
        unchanged = self.snapshot(read_only, **{"If-None-Match": f'"other", W/{etag}'})
        self.assertEqual((unchanged[0], unchanged[1]["ETag"], unchanged[2]), (304, etag, ""))
        self.admin("status", "source_a", value="error")
        status, headers, snapshot = self.snapshot(read_only, **{"If-None-Match": etag})
        self.assertEqual(status, 200)
        self.assertNotEqual(headers["ETag"], etag)
        item = snapshot["status"][0]
        self.assertEqual((item["state"], snapshot["tasks"], snapshot["receipts"]), ("error", [], []))
        self.assertIn("since", item)
        self.assertTrue(item["reason"])
        self.admin("status", "source_a", value="ok")
        recovered = self.snapshot(read_only)[2]
        self.assertEqual(recovered["status"][0]["state"], "ok")
        self.assertNotIn("reason", recovered["status"][0])
        self.now += SNAPSHOT_TTL // 2
        self.assertNotEqual(self.snapshot(read_only)[2]["observed_at"], recovered["observed_at"])

    def test_approval_receipts_and_idempotent_replay(self):
        device, _ = self.enroll()
        other, _ = self.enroll(new=True)
        approved = self.task(device, "approval")
        denied = self.task(device, "approval")
        self.assertTrue(denied["options"][1]["confirm"])
        for task, request_id, option in ((approved, "approve", "approve"), (denied, "deny", "deny")):
            first = self.action(device, task, request_id, option=option)
            retry = self.action(device, task, request_id, option=option)
            self.assertEqual((first[0], first[2]), (202, {"accepted": True}))
            self.assertEqual((retry[0], retry[2]), (first[0], first[2]))
        self.assertEqual(self.action(device, denied, "approve", option="deny")[0], 400)
        self.assertEqual(self.action(other, approved, "lost-race", option="approve")[0], 409)
        snapshot = self.snapshot(device)[2]
        self.assertEqual(snapshot["tasks"], [])
        self.assertEqual(snapshot["receipts"], [
            {"request_id": "approve", "task_id": approved["id"], "revision": 1, "state": "accepted"},
            {"request_id": "deny", "task_id": denied["id"], "revision": 1, "state": "rejected"},
        ])
        self.assertEqual(self.snapshot(other)[2]["receipts"][0]["state"], "handled_elsewhere")

    def test_competing_clients_and_admin_completion(self):
        first, _ = self.enroll()
        second, _ = self.enroll(new=True)
        task = self.task(first, "approval")
        with ThreadPoolExecutor(max_workers=2) as clients:
            attempts = [clients.submit(self.action, token, task, "same-id", option="approve") for token in (first, second)]
            self.assertEqual(sorted(attempt.result()[0] for attempt in attempts), [202, 409])
        other_task = self.task(first, "approval")
        self.admin("deny", other_task["id"], revision=other_task["revision"])
        self.assertEqual(self.action(first, other_task, option="approve")[0], 409)
        self.assertIn("模拟网站操作员已拒绝", self.request("GET", "/")[2])

    def test_short_text_limits_and_escaping(self):
        device, _ = self.enroll()
        task = self.task(device, "text")
        limit = task["input"]["max_length"]
        self.assertEqual(self.action(device, task, answer="a" * (limit + 1))[0], 400)
        self.assertEqual(self.action(device, task, answer="first\nsecond")[0], 400)
        self.assertEqual(self.action(device, task, option="approve")[0], 400)
        self.assertEqual(self.action(device, task, answer="<b>演示文本</b>")[0], 202)
        self.assertEqual(self.snapshot(device)[2]["receipts"][0]["state"], "accepted")
        page = self.request("GET", "/")[2]
        self.assertIn("&lt;b&gt;演示文本&lt;/b&gt;", page)
        self.assertNotIn("<b>演示文本</b>", page)

    def test_practice_image_refresh_rejection_and_acceptance(self):
        device, _ = self.enroll()
        # Known synthetic digits for the fixture. The test does not read the image to obtain an answer.
        with patch("server.secrets.choice", side_effect="234534564567"):
            task = self.task(device, "captcha")
            png = base64.b64decode(task["image"]["data"], validate=True)
            self.assertEqual(task["image"]["mime"], "image/png")
            self.assertEqual(png[:8], b"\x89PNG\r\n\x1a\n")
            self.assertLess(len(png), 256 * 1024)
            self.assertLessEqual(max(struct.unpack(">II", png[16:24])), 4096)
            self.assertNotIn("answer", task)
            self.assertTrue(task["refreshable"])
            self.assertEqual(self.action(device, task, "refresh", refresh=True)[0], 202)
            self.assertEqual(self.action(device, task, "refresh", refresh=True)[0], 202)
            newer = self.snapshot(device)[2]["tasks"][0]
            self.assertEqual((newer["revision"], newer["expires_at"]), (2, task["expires_at"]))
            self.assertNotEqual(newer["image"], task["image"])
            self.assertEqual(self.action(device, task, "old", answer="2345")[0], 410)
            self.assertEqual(self.action(device, newer, "wrong", answer="2222")[0], 202)
            corrected = self.snapshot(device)[2]["tasks"][0]
            self.assertEqual(corrected["revision"], 3)
            self.assertNotEqual(corrected["image"], newer["image"])
            self.assertEqual(self.action(device, corrected, "correct", answer="4567")[0], 202)
        result = self.snapshot(device)[2]
        self.assertEqual(result["tasks"], [])
        self.assertEqual([receipt["state"] for receipt in result["receipts"]], ["refreshed", "expired", "rejected", "accepted"])
        self.assertEqual([receipt["revision"] for receipt in result["receipts"]], [1, 1, 2, 3])
        history = self.request("GET", "/")[2].split('id="history"', 1)[1]
        for answer in ("2222", "4567"):
            self.assertNotIn(answer, history)

    def test_expiry_removes_task_and_updates_etag(self):
        device, _ = self.enroll()
        task = self.task(device, "text")
        etag = self.snapshot(device)[1]["ETag"]
        self.now += TASK_TTL
        expired = self.snapshot(device, **{"If-None-Match": etag})
        self.assertEqual((expired[0], expired[2]["tasks"]), (200, []))
        self.assertEqual(self.action(device, task, "late", answer="too late")[0], 410)
        self.assertEqual(self.snapshot(device)[2]["receipts"][0]["state"], "expired")

    def test_invalid_requests_and_admin_form_protection(self):
        self.assertEqual(self.request("GET", "/", Host="example.invalid")[0], 400)
        self.admin("issue_code", key="invalid", expected=403)
        self.assertEqual(self.request("POST", API + "enroll", b"not JSON", **{"Content-Type": "application/json"})[0], 400)
        self.assertEqual(self.request("POST", API + "enroll", {"code": self.code(), "scopes": ["tasks"]})[0], 400)
        self.assertEqual(self.request("POST", API + "enroll", b"{}", **{"Content-Type": "text/plain"})[0], 415)
        self.assertEqual(self.request("POST", API + "enroll", b"x" * 5000, **{"Content-Type": "application/json"})[0], 413)


if __name__ == "__main__":
    unittest.main()
