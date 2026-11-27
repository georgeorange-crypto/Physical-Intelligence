"""Small dependency-free HTTP bridge from the robot to the PC web server."""

from copy import deepcopy
import json
import queue
import threading
import time
from urllib import error, parse, request


class RobotWebClient:
    """Poll commands and asynchronously upload robot telemetry."""

    def __init__(self, server_url, robot_token, robot_id="dofbot-01"):
        self.server_url = str(server_url).rstrip("/")
        self.robot_token = str(robot_token)
        self.robot_id = str(robot_id)
        if not self.server_url:
            raise ValueError("server_url is required")
        if not self.robot_token:
            raise ValueError("robot_token is required")

        self.commands = queue.Queue(maxsize=20)
        self.outgoing = queue.Queue(maxsize=100)
        self._stop = threading.Event()
        self._status_lock = threading.Lock()
        self._frame_lock = threading.Lock()
        self._status = {
            "robot_id": self.robot_id,
            "actual_mode": "idle",
            "state": "starting",
            "calibration": None,
            "metrics": {},
            "error": None,
        }
        self._latest_frame = None
        self._threads = []

    @property
    def enabled(self):
        return True

    def start(self):
        self._threads = [
            threading.Thread(
                target=self._command_loop,
                name="arm-web-command",
                daemon=True,
            ),
            threading.Thread(
                target=self._upload_loop,
                name="arm-web-upload",
                daemon=True,
            ),
            threading.Thread(
                target=self._heartbeat_loop,
                name="arm-web-heartbeat",
                daemon=True,
            ),
        ]
        for thread in self._threads:
            thread.start()

    def stop(self):
        self._stop.set()
        for thread in self._threads:
            thread.join(timeout=1.0)

    def update_status(
        self,
        actual_mode,
        state,
        calibration=None,
        metrics=None,
        error_message=None,
    ):
        with self._status_lock:
            self._status = {
                "robot_id": self.robot_id,
                "actual_mode": str(actual_mode),
                "state": str(state),
                "calibration": deepcopy(calibration),
                "metrics": deepcopy(metrics or {}),
                "error": error_message,
            }

    def next_command(self):
        try:
            return self.commands.get_nowait()
        except queue.Empty:
            return None

    def download_voice_audio(self, audio_id):
        """Download one authenticated browser recording from the PC server."""
        path = "/api/robot/voice/audio/" + parse.quote(str(audio_id), safe="")
        req = request.Request(
            self.server_url + path,
            method="GET",
            headers=self._headers(),
        )
        with request.urlopen(req, timeout=10.0) as response:
            audio = response.read(4 * 1024 * 1024 + 1)
        if len(audio) > 4 * 1024 * 1024:
            raise RuntimeError("Browser voice recording exceeds 4 MB")
        if len(audio) < 44 or audio[:4] != b"RIFF" or audio[8:12] != b"WAVE":
            raise RuntimeError("PC server returned an invalid WAV recording")
        return audio

    def acknowledge(
        self,
        command_id,
        ok,
        actual_mode,
        error_message=None,
        calibration=None,
        result=None,
    ):
        self._enqueue(
            "json",
            "/api/robot/commands/{}/ack".format(
                parse.quote(str(command_id), safe="")
            ),
            {
                "ok": bool(ok),
                "actual_mode": str(actual_mode),
                "error": error_message,
                "calibration": calibration,
                "result": result,
            },
        )

    def publish_detections(self, frame_id, detections):
        targets = []
        for item in detections:
            targets.append(
                {
                    "name": item.name,
                    "confidence": float(item.confidence),
                    "box": [float(value) for value in item.box],
                    "center_px": [int(value) for value in item.center_px],
                    "arm_xy": [float(value) for value in item.arm_xy],
                }
            )
        self._enqueue(
            "json",
            "/api/robot/detections",
            {
                "robot_id": self.robot_id,
                "frame_id": str(frame_id),
                "targets": targets,
            },
        )

    def publish_event(
        self,
        event_id,
        class_name,
        confidence,
        target_arm,
        status,
        duration_ms,
        retry_count=0,
        error_code=None,
        error_message=None,
    ):
        self._enqueue(
            "json",
            "/api/robot/event",
            {
                "robot_id": self.robot_id,
                "event_id": str(event_id),
                "class_name": str(class_name),
                "bin_name": str(class_name),
                "confidence": float(confidence),
                "target_arm": [float(value) for value in target_arm],
                "status": str(status),
                "duration_ms": int(duration_ms),
                "retry_count": int(retry_count),
                "error_code": error_code,
                "error": error_message,
            },
        )

    def publish_frame(self, jpeg_bytes):
        if not jpeg_bytes:
            return
        with self._frame_lock:
            self._latest_frame = bytes(jpeg_bytes)

    def _enqueue(self, kind, path, body):
        try:
            self.outgoing.put_nowait((kind, path, body))
        except queue.Full:
            try:
                self.outgoing.get_nowait()
            except queue.Empty:
                pass
            try:
                self.outgoing.put_nowait((kind, path, body))
            except queue.Full:
                pass

    def _headers(self, content_type=None):
        headers = {
            "Authorization": "Bearer " + self.robot_token,
            "User-Agent": "dofbot-web-bridge/1.0",
        }
        if content_type:
            headers["Content-Type"] = content_type
        return headers

    def _request(self, method, path, body=None, content_type=None, timeout=3.0):
        url = self.server_url + path
        data = body
        if body is not None and content_type == "application/json":
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        req = request.Request(
            url,
            data=data,
            method=method,
            headers=self._headers(content_type),
        )
        with request.urlopen(req, timeout=timeout) as response:
            payload = response.read()
            if not payload:
                return None
            return json.loads(payload.decode("utf-8"))

    def _command_loop(self):
        path = "/api/robot/commands/next?robot_id=" + parse.quote(
            self.robot_id, safe=""
        )
        while not self._stop.is_set():
            try:
                command = self._request("GET", path, timeout=2.5)
                if command:
                    try:
                        self.commands.put(command, timeout=0.5)
                    except queue.Full:
                        pass
            except error.HTTPError as exc:
                if exc.code not in (204,):
                    print("[web] command poll HTTP error:", exc.code)
            except (error.URLError, TimeoutError, json.JSONDecodeError) as exc:
                print("[web] command poll unavailable:", exc)
            self._stop.wait(0.5)

    def _heartbeat_loop(self):
        while not self._stop.is_set():
            with self._status_lock:
                status = dict(self._status)
            try:
                self._request(
                    "POST",
                    "/api/robot/status",
                    body=status,
                    content_type="application/json",
                    timeout=3.0,
                )
            except (error.HTTPError, error.URLError, TimeoutError) as exc:
                print("[web] heartbeat unavailable:", exc)
            self._stop.wait(2.0)

    def _upload_loop(self):
        last_frame_upload = 0.0
        while not self._stop.is_set():
            try:
                kind, path, body = self.outgoing.get(timeout=0.1)
                if kind == "json":
                    self._request(
                        "POST",
                        path,
                        body=body,
                        content_type="application/json",
                        timeout=4.0,
                    )
            except queue.Empty:
                pass
            except (error.HTTPError, error.URLError, TimeoutError) as exc:
                print("[web] upload unavailable:", exc)

            now = time.monotonic()
            if now - last_frame_upload < 0.2:
                continue
            with self._frame_lock:
                frame = self._latest_frame
                self._latest_frame = None
            if frame:
                try:
                    self._request(
                        "POST",
                        "/api/robot/frame",
                        body=frame,
                        content_type="image/jpeg",
                        timeout=3.0,
                    )
                    last_frame_upload = now
                except (error.HTTPError, error.URLError, TimeoutError) as exc:
                    print("[web] frame upload unavailable:", exc)
