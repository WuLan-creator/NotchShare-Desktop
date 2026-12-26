"""Local example of the notchshare.site.v2 website API."""

import argparse
import hashlib
import hmac
import json
import secrets
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock
from urllib.parse import parse_qs
from uuid import uuid4

from admin import render_admin
from practice_image import GLYPHS, render_image


HOST = "127.0.0.1"
API = "/notchshare/v2/"
SITE_NAME = "NotchShare 模拟站"
STATUSES = ("ok", "warning", "error", "unknown")
OPTIONS = [
    {"id": "approve", "label": "同意", "style": "primary"},
    {"id": "deny", "label": "拒绝", "style": "danger", "confirm": True},
]
TASK_TITLES = {"approval": "访问演示项目库", "text": "填写交接备注", "captcha": "输入练习图片中的数字"}
CODE_TTL = 600
TASK_TTL = 120
SNAPSHOT_TTL = 120
MAX_BODY = 4096
MAX_ACTIVE_TASKS = 16
MAX_SNAPSHOT_RECEIPTS = 64


def utc(timestamp):
    return datetime.fromtimestamp(timestamp, timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


class ApiError(Exception):
    def __init__(self, status, error):
        super().__init__(error)
        self.status = status
        self.error = error


@dataclass
class Device:
    id: int
    scopes: list
    requests: dict = field(default_factory=dict)


@dataclass
class Task:
    id: str
    kind: str
    expires_at: float
    revision: int = 1
    state: str = "pending"
    answer: str = ""
    image: dict | None = None
    body: str = ""

    def replace_image(self):
        digits = "".join(secrets.choice(tuple(GLYPHS)) for _ in range(4))
        while digits == self.answer:
            digits = "".join(secrets.choice(tuple(GLYPHS)) for _ in range(4))
        self.answer = digits
        self.image = render_image(digits)

    def snapshot(self):
        result = {
            "id": self.id, "kind": self.kind, "title": TASK_TITLES[self.kind],
            "revision": self.revision, "expires_at": utc(self.expires_at),
        }
        if self.body:
            result["body"] = self.body
        if self.kind == "approval":
            result["options"] = OPTIONS
        elif self.kind == "captcha":
            result.update(image=self.image, input={"max_length": 4}, refreshable=True)
        else:
            result["input"] = {"max_length": 64}
        return result


class Demo:
    """In-memory website state. HTTP handlers serialize reads and writes with lock."""

    def __init__(self, clock=time.time):
        self.lock = Lock()
        self.clock = clock
        self.started_at = clock()
        self.status_changed_at = self.tasks_changed_at = self.started_at
        self.sources = {
            "source_a": {"id": "source_a", "name": "演示采集页 A", "state": "ok"},
            "source_b": {"id": "source_b", "name": "演示采集页 B", "state": "ok"},
        }
        self.tasks = {}
        self.devices = {}
        self.last_device_id = 0
        self.history = []
        self.admin_key = secrets.token_urlsafe(24)
        self.request_key = secrets.token_bytes(32)
        self.issue_code()

    def issue_code(self):
        self.code = secrets.token_urlsafe(9)
        self.code_expires = self.clock() + CODE_TTL

    def enroll(self, body):
        code, scopes = body.get("code"), body.get("scopes", ["status"])
        if not isinstance(code, str) or scopes not in (["status"], ["status", "tasks"], ["tasks", "status"]):
            raise ApiError(400, "invalid_enrollment")
        if not self.code or self.clock() >= self.code_expires or code != self.code:
            raise ApiError(401, "invalid_or_expired_code")
        self.code = ""
        self.last_device_id += 1
        token = secrets.token_urlsafe(32)
        self.devices[token] = Device(self.last_device_id, scopes)
        return {"token": token, "scopes": scopes}

    def authorize(self, authorization):
        scheme, _, token = authorization.partition(" ")
        device = self.devices.get(token) if scheme.lower() == "bearer" else None
        if device is None:
            raise ApiError(401, "invalid_or_revoked_token")
        return device

    def set_status(self, source_id, state):
        if source_id not in self.sources or state not in STATUSES:
            raise ApiError(400, "invalid_status")
        source = self.sources[source_id]
        if state != source["state"]:
            now = self.clock()
            source["state"] = state
            source.pop("reason", None)
            source.pop("since", None)
            reasons = {"warning": "演示响应较慢", "error": "演示服务返回 HTTP 503", "unknown": "尚未取得演示状态"}
            if state != "ok":
                source.update(reason=reasons[state], since=utc(now))
            self.status_changed_at = now

    def add_task(self, kind):
        if kind not in TASK_TITLES:
            raise ApiError(400, "invalid_task_kind")
        now = self.clock()
        self.expire_tasks(now)
        if sum(task.state == "pending" for task in self.tasks.values()) >= MAX_ACTIVE_TASKS:
            raise ApiError(409, "too_many_active_tasks")
        task = Task(uuid4().hex, kind, int(now) + TASK_TTL)
        if kind == "captcha":
            task.replace_image()
        self.tasks[task.id] = task
        self.tasks_changed_at = now
        return task

    def finish(self, task, state, note):
        task.state = state
        task.answer = ""
        task.image = None
        self.note(task, note)

    def note(self, task, message):
        self.tasks_changed_at = self.clock()
        entry = (utc(self.tasks_changed_at), TASK_TITLES[task.kind], message)
        self.history = [entry, *self.history[:14]]

    def expire_tasks(self, now):
        for task in self.tasks.values():
            if task.state == "pending" and now >= task.expires_at:
                self.finish(task, "expired", "任务已过期")

    def snapshot(self, device):
        now = self.clock()
        self.expire_tasks(now)
        heartbeat_interval = SNAPSHOT_TTL // 2
        heartbeat = self.started_at + int((now - self.started_at) // heartbeat_interval) * heartbeat_interval
        observed = max(self.status_changed_at, heartbeat)
        tasks, receipts = [], []
        if "tasks" in device.scopes:
            observed = max(observed, self.tasks_changed_at)
            tasks = [task.snapshot() for task in self.tasks.values() if task.state == "pending"]
            # Retries retain their original response for the lifetime of the demo.
            # The snapshot only carries the latest receipts, within the wire limit.
            receipts = [request[2] for request in list(device.requests.values())[-MAX_SNAPSHOT_RECEIPTS:]]
        return {
            "schema": "notchshare.site.v2", "site": {"name": SITE_NAME},
            "observed_at": utc(observed), "ttl_seconds": SNAPSHOT_TTL,
            "status": list(self.sources.values()), "tasks": tasks, "receipts": receipts,
        }

    def handle_action(self, device, body):
        if "tasks" not in device.scopes:
            raise ApiError(403, "tasks_scope_required")
        task_id, request_id, revision = (body.get(key) for key in ("task_id", "request_id", "revision"))
        choice = set(body) - {"task_id", "request_id", "revision"}
        if (not all(isinstance(value, str) and 0 < len(value) <= 128 for value in (task_id, request_id))
                or type(revision) is not int or revision < 1 or len(choice) != 1
                or not choice <= {"option", "answer", "refresh"}):
            raise ApiError(400, "invalid_action")
        field_name = choice.pop()
        value = body[field_name]
        if field_name == "refresh":
            if value is not True:
                raise ApiError(400, "invalid_action")
        elif not isinstance(value, str) or not value.strip() or not value.isprintable() or len(value) > 64:
            raise ApiError(400, "invalid_action")

        # A temporary keyed receipt detects changed retries without storing the answer.
        target = hmac.digest(self.request_key,
                             encode_json([task_id, revision, field_name, value]), "sha256")
        prior = device.requests.get(request_id)
        if prior:
            if not hmac.compare_digest(prior[0], target):
                raise ApiError(400, "request_id_reused")
            return prior[1]

        self.expire_tasks(self.clock())
        task = self.tasks.get(task_id)
        if task is None or task.revision != revision or task.state == "expired":
            status, state = 410, "expired"
        elif task.state != "pending":
            status, state = 409, "handled_elsewhere"
        else:
            status, state = 202, self.apply_action(task, field_name, value, f"NotchShare 设备 {device.id} ")
        receipt = {"request_id": request_id, "task_id": task_id, "revision": revision, "state": state}
        device.requests[request_id] = (target, status, receipt)
        return status

    def apply_action(self, task, field_name, value, actor):
        if task.kind == "approval" and field_name == "option" and value in ("approve", "deny"):
            state, label = ("accepted", "同意") if value == "approve" else ("rejected", "拒绝")
            self.finish(task, state, f"{actor}已{label}")
            return state
        if (task.kind == "text" and field_name == "answer" and value.strip()
                and value.isprintable() and len(value) <= 64):
            self.finish(task, "accepted", f"{actor}已提交短文本：{value.strip()}")
            return "accepted"
        if task.kind == "captcha":
            if field_name == "answer" and len(value) <= 4 and value == task.answer:
                self.finish(task, "accepted", f"{actor}输入正确")
                return "accepted"
            if field_name == "refresh" or (field_name == "answer" and value.strip() and len(value) <= 4):
                refreshed = field_name == "refresh"
                task.replace_image()
                task.revision += 1
                task.body = "已换图" if refreshed else "上次输入有误，图片已更换"
                self.note(task, f"{actor}：{task.body}")
                return "refreshed" if refreshed else "rejected"
        raise ApiError(400, "invalid_task_action")

    def admin_action(self, data):
        if data.get("key") != self.admin_key:
            raise ApiError(403, "invalid_admin_form")
        operation, target = data.get("operation"), data.get("target")
        if operation == "issue_code":
            self.issue_code()
        elif operation == "status":
            self.set_status(target, data.get("value"))
        elif operation == "task":
            self.add_task(target)
        elif operation == "revoke":
            for token, device in self.devices.items():
                if str(device.id) == target:
                    del self.devices[token]
                    break
        elif operation in ("approve", "deny", "answer", "refresh"):
            self.expire_tasks(self.clock())
            task = self.tasks.get(target)
            if task is None or task.state != "pending" or str(task.revision) != data.get("revision"):
                raise ApiError(409, "task_changed_reload_admin")
            fields = {"approve": ("option", "approve"), "deny": ("option", "deny"),
                      "answer": ("answer", data.get("value", "")), "refresh": ("refresh", True)}
            self.apply_action(task, *fields[operation], "模拟网站操作员")
        else:
            raise ApiError(400, "invalid_admin_operation")


def encode_json(value):
    return json.dumps(value, ensure_ascii=True, separators=(",", ":")).encode("utf-8")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        # This demo does not log requests or their contents.
        pass

    def reply(self, status, content=b"", content_type="application/json; charset=utf-8", headers=()):
        self.send_response(status)
        if status != 304:
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'")
        if status == 401:
            self.send_header("WWW-Authenticate", "Bearer")
        for key, value in headers:
            self.send_header(key, value)
        self.end_headers()
        if content:
            self.wfile.write(content)

    def read_body(self, content_type):
        if self.headers.get_content_type() != content_type:
            raise ApiError(415, "unsupported_content_type")
        size = self.headers.get("Content-Length", "")
        if not size.isascii() or not size.isdecimal() or len(size) > 5 or self.headers.get("Transfer-Encoding"):
            raise ApiError(400, "invalid_content_length")
        if int(size) > MAX_BODY:
            raise ApiError(413, "body_too_large")
        data = self.rfile.read(int(size))
        try:
            raw = data.decode("utf-8")
            if content_type == "application/json":
                result = json.loads(raw)
                if not isinstance(result, dict):
                    raise ValueError("expected object")
                return result
            return {key: values[0] for key, values in parse_qs(raw, max_num_fields=8).items()}
        except (ValueError, RecursionError):
            raise ApiError(400, "invalid_body") from None

    def do_GET(self):
        self.serve_demo()

    def do_POST(self):
        self.serve_demo()

    def serve_demo(self):
        try:
            port = self.server.server_port
            valid_hosts = [f"{HOST}:{port}"]
            if port == 80:
                valid_hosts.append(HOST)
            if self.headers.get("Host") not in valid_hosts:
                raise ApiError(400, "invalid_host")
            self.route(self.server.demo)
        except ApiError as error:
            self.reply(error.status, encode_json({"error": error.error}))

    def route(self, demo):
        route = (self.command, self.path)
        if self.command == "GET" and self.path.partition("?")[0] == "/":
            with demo.lock:
                demo.expire_tasks(demo.clock())
                page = render_admin(demo, SITE_NAME, API, TASK_TITLES, STATUSES)
            self.reply(200, page, "text/html; charset=utf-8")
        elif route == ("POST", "/admin"):
            body = self.read_body("application/x-www-form-urlencoded")
            with demo.lock:
                demo.admin_action(body)
            self.reply(303, headers=(("Location", "/"),))
        elif route == ("POST", API + "enroll"):
            body = self.read_body("application/json")
            with demo.lock:
                result = demo.enroll(body)
            self.reply(200, encode_json(result))
        elif route == ("GET", API + "snapshot"):
            with demo.lock:
                device = demo.authorize(self.headers.get("Authorization", ""))
                content = encode_json(demo.snapshot(device))
            etag = '"' + hashlib.sha256(content).hexdigest() + '"'
            tags = self.headers.get("If-None-Match", "").split(",")
            matched = any(tag.strip().removeprefix("W/") in (etag, "*") for tag in tags)
            headers = (("ETag", etag),)
            if matched:
                self.reply(304, headers=headers)
            else:
                self.reply(200, content, headers=headers)
        elif route == ("POST", API + "action"):
            body = self.read_body("application/json")
            with demo.lock:
                device = demo.authorize(self.headers.get("Authorization", ""))
                status = demo.handle_action(device, body)
            responses = {202: {"accepted": True}, 409: {"error": "handled_elsewhere"}, 410: {"error": "expired"}}
            self.reply(status, encode_json(responses[status]))
        else:
            raise ApiError(404, "not_found")


class DemoServer(ThreadingHTTPServer):
    def __init__(self, port, demo=None):
        self.demo = demo if demo is not None else Demo()
        super().__init__((HOST, port), Handler)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765, help="loopback port (default: 8765)")
    args = parser.parse_args()
    with DemoServer(args.port) as server:
        print(f"Admin UI: http://{HOST}:{server.server_port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
