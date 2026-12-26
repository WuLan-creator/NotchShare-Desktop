"""Local producer protocol library. This does not modify or log into a website.

The website keeps its own login/cookies and manually verifies the answer.
Neither image nor answer is logged by this library.
"""
import json
from pathlib import Path
import socket
import struct

LIMIT = 4 * 1024 * 1024


class AgentClient:
    def __init__(self, directory):
        self.directory = Path(directory)

    @staticmethod
    def _read(stream, count):
        parts = []
        while count:
            piece = stream.recv(count)
            if not piece:
                raise RuntimeError('server_ops_disconnected')
            parts.append(piece)
            count -= len(piece)
        return b''.join(parts)

    def request(self, action, **fields):
        token = (self.directory / 'api-token').read_bytes()
        if len(token) != 32:
            raise RuntimeError('server_ops_local_token_invalid')
        payload = json.dumps(dict(fields, action=action, token=token.hex()),
                             ensure_ascii=False).encode('utf-8')
        if not payload or len(payload) > LIMIT:
            raise RuntimeError('server_ops_message_limit')
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as stream:
            stream.settimeout(45)
            stream.connect(str(self.directory / 'agent.sock'))
            stream.sendall(struct.pack('!I', len(payload)) + payload)
            count = struct.unpack('!I', self._read(stream, 4))[0]
            if not 0 < count <= LIMIT:
                raise RuntimeError('server_ops_message_limit')
            reply = json.loads(self._read(stream, count))
        if reply.get('ok') is not True:
            known = {'server_ops_not_authorized', 'server_ops_invalid',
                     'server_ops_revision', 'server_ops_handled',
                     'server_ops_expired', 'server_ops_missing',
                     'server_ops_attempt_limit', 'server_ops_queue_limit',
                     'server_ops_image_invalid', 'server_ops_image_limit',
                     'module_storage', 'agent_storage', 'server_ops_job_closed'}
            code = reply.get('error')
            raise RuntimeError(code if code in known else 'server_ops_local_request_failed')
        return reply['result']

    def create(self, **challenge):
        return self.request('captcha.create', **challenge)

    def wait(self, request_id, revision, seconds=20):
        return self.request('captcha.wait', id=request_id, revision=revision,
                            wait_seconds=max(0, min(seconds, 30)))

    def result(self, request_id, revision, accepted):
        return self.request('captcha.result', id=request_id, revision=revision,
                            accepted=bool(accepted))

    def refresh_result(self, request_id, revision, command_until, outcome):
        return self.request('captcha.refresh_result', id=request_id, revision=revision,
                            command_until=command_until, outcome=outcome)

    def cancel(self, request_id, revision):
        return self.request('captcha.cancel', id=request_id, revision=revision)

    def status(self):
        return self.request('status')
