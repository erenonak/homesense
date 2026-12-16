"""HomeSense backend.

- Subscribes to device telemetry over MQTTS (mTLS) and stores every reading in
  Azure Blob Storage (the "DB").
- Exposes a REST API (HTTPS + JWT) for the homeowner / Postman.
- Sends commands to the device by publishing them to MQTT.
"""
import json
import os
import ssl
import threading
from datetime import datetime, timedelta, timezone
from functools import wraps
from pathlib import Path

import jwt
import paho.mqtt.client as mqtt
from flask import Flask, jsonify, request, send_from_directory

# ---------- config (everything comes from env / .env, no secrets in code) ----------
CONNECTION_STRING = os.environ.get("CONNECTION_STRING")
CONTAINER_NAME = os.environ.get("CONTAINER_NAME", "readings")
LOCAL_DATA_DIR = os.environ.get("LOCAL_DATA_DIR", "data")  # only used without CONNECTION_STRING

MQTT_HOST = os.environ.get("MQTT_HOST", "localhost")
MQTT_PORT = int(os.environ.get("MQTT_PORT", "8883"))
MQTT_CA = os.environ.get("MQTT_CA", "certs/ca.crt")
MQTT_CERT = os.environ.get("MQTT_CERT", "certs/homesense-backend.crt")
MQTT_KEY = os.environ.get("MQTT_KEY", "certs/homesense-backend.key")
MQTT_CLIENT_ID = os.environ.get("MQTT_CLIENT_ID", "homesense-backend")

JWT_SECRET = os.environ.get("JWT_SECRET")
JWT_EXPIRES_MIN = int(os.environ.get("JWT_EXPIRES_MIN", "60"))
API_USER = os.environ.get("API_USER", "ahmet")
API_PASSWORD = os.environ.get("API_PASSWORD")

if not JWT_SECRET or not API_PASSWORD:
    raise RuntimeError("JWT_SECRET and API_PASSWORD must be set (see .env.example)")

TELEMETRY_TOPIC = "homesense/+/telemetry"
COMMAND_TOPIC = "homesense/{device_id}/commands"
ALLOWED_COMMANDS = ("heater_on", "heater_off")


# ---------- storage ----------
class BlobStorage:
    def __init__(self, connection_string, container_name):
        from azure.storage.blob import BlobServiceClient

        service = BlobServiceClient.from_connection_string(connection_string)
        self.container = service.get_container_client(container_name)

    def save(self, name, data):
        self.container.upload_blob(name=name, data=json.dumps(data), overwrite=True)

    def list(self, prefix):
        return sorted(b.name for b in self.container.list_blobs(name_starts_with=prefix))

    def load(self, name):
        return json.loads(self.container.download_blob(name).readall())


class LocalStorage:
    """Same interface as BlobStorage, writes JSON files to a folder (for local tests)."""

    def __init__(self, root):
        self.root = Path(root)

    def save(self, name, data):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data))

    def list(self, prefix):
        folder = self.root / prefix
        if not folder.is_dir():
            return []
        return sorted(f"{prefix}{p.name}" for p in folder.glob("*.json"))

    def load(self, name):
        return json.loads((self.root / name).read_text())


storage = (
    BlobStorage(CONNECTION_STRING, CONTAINER_NAME)
    if CONNECTION_STRING
    else LocalStorage(LOCAL_DATA_DIR)
)


def get_readings(device_id, limit):
    names = storage.list(f"{device_id}/")[-limit:]
    return [storage.load(n) for n in names]


# ---------- MQTT (device <-> cloud) ----------
def on_connect(client, userdata, flags, reason_code, properties):
    print(f"[mqtt] connected to {MQTT_HOST}:{MQTT_PORT} ({reason_code})", flush=True)
    client.subscribe(TELEMETRY_TOPIC, qos=1)


def on_message(client, userdata, msg):
    try:
        reading = json.loads(msg.payload)
        device_id = msg.topic.split("/")[1]
        # topic decides the device id, so a device can't write into another one's data
        reading["deviceId"] = device_id
        ts = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
        storage.save(f"{device_id}/{ts}.json", reading)
        print(f"[mqtt] stored reading from {device_id}", flush=True)
    except Exception as exc:  # bad payload shouldn't kill the subscriber
        print(f"[mqtt] could not store message on {msg.topic}: {exc}", flush=True)


mqtt_client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=MQTT_CLIENT_ID)
mqtt_client.tls_set(
    ca_certs=MQTT_CA,
    certfile=MQTT_CERT,
    keyfile=MQTT_KEY,
    tls_version=ssl.PROTOCOL_TLS_CLIENT,
)
mqtt_client.on_connect = on_connect
mqtt_client.on_message = on_message
_mqtt_started = threading.Event()


def start_mqtt():
    if _mqtt_started.is_set():
        return
    _mqtt_started.set()
    mqtt_client.connect_async(MQTT_HOST, MQTT_PORT, keepalive=60)
    mqtt_client.loop_start()


# ---------- JWT ----------
def create_token(username):
    now = datetime.now(timezone.utc)
    payload = {
        "sub": username,
        "iat": now,
        "exp": now + timedelta(minutes=JWT_EXPIRES_MIN),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm="HS256")


def jwt_required(view):
    @wraps(view)
    def wrapper(*args, **kwargs):
        header = request.headers.get("Authorization", "")
        if not header.startswith("Bearer "):
            return jsonify({"error": "missing bearer token"}), 401
        try:
            claims = jwt.decode(header[7:], JWT_SECRET, algorithms=["HS256"])
        except jwt.ExpiredSignatureError:
            return jsonify({"error": "token expired"}), 401
        except jwt.InvalidTokenError:
            return jsonify({"error": "invalid token"}), 401
        request.user = claims["sub"]
        return view(*args, **kwargs)

    return wrapper


# ---------- REST API ----------
app = Flask(__name__)
DASHBOARD_DIR = Path(__file__).resolve().parent / "dashboard"


# web dashboard: a static page that uses the same REST API (login + JWT) as Postman
@app.get("/")
@app.get("/dashboard")
def dashboard():
    return send_from_directory(DASHBOARD_DIR, "index.html")


@app.get("/dashboard/<path:filename>")
def dashboard_files(filename):
    return send_from_directory(DASHBOARD_DIR, filename)


@app.get("/health")
def health():
    return jsonify({"status": "ok", "mqttConnected": mqtt_client.is_connected()})


@app.post("/auth/login")
def login():
    body = request.get_json(silent=True) or {}
    if body.get("username") != API_USER or body.get("password") != API_PASSWORD:
        return jsonify({"error": "wrong username or password"}), 401
    return jsonify(
        {
            "access_token": create_token(API_USER),
            "token_type": "Bearer",
            "expires_in": JWT_EXPIRES_MIN * 60,
        }
    )


@app.get("/devices/<device_id>/readings/latest")
@jwt_required
def latest_reading(device_id):
    readings = get_readings(device_id, 1)
    if not readings:
        return jsonify({"error": "No readings found"}), 404
    return jsonify(readings[0])


@app.get("/devices/<device_id>/readings")
@jwt_required
def reading_history(device_id):
    limit = request.args.get("limit", default=20, type=int)
    return jsonify(get_readings(device_id, limit))


@app.post("/devices/<device_id>/commands")
@jwt_required
def send_command(device_id):
    body = request.get_json(silent=True) or {}
    command = body.get("command")
    if command not in ALLOWED_COMMANDS:
        return jsonify({"error": "command must be heater_on or heater_off"}), 400
    if not mqtt_client.is_connected():
        return jsonify({"error": "MQTT broker not reachable"}), 503

    payload = {
        "deviceId": device_id,
        "command": command,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "sentBy": request.user,
    }
    info = mqtt_client.publish(
        COMMAND_TOPIC.format(device_id=device_id), json.dumps(payload), qos=1
    )
    info.wait_for_publish(timeout=5)
    # keep the last command in the DB too
    storage.save(f"commands/{device_id}.json", payload)
    return jsonify(payload), 201


start_mqtt()

if __name__ == "__main__":
    # local run without gunicorn, still HTTPS
    app.run(
        host="0.0.0.0",
        port=5000,
        ssl_context=(
            os.environ.get("API_CERT", "certs/api.crt"),
            os.environ.get("API_KEY", "certs/api.key"),
        ),
    )
