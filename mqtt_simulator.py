import json
import os
import random
import ssl
import time
from datetime import datetime, timezone

import paho.mqtt.client as mqtt

BROKER_HOST = os.environ.get("MQTT_HOST", "localhost")
BROKER_PORT = int(os.environ.get("MQTT_PORT", "8883"))  # MQTTS
DEVICE_ID = os.environ.get("DEVICE_ID", "livingroom-01")
# mTLS: the device proves who it is with its own client certificate
CA_CERT = os.environ.get("MQTT_CA", "certs/ca.crt")
DEVICE_CERT = os.environ.get("MQTT_CERT", f"certs/{DEVICE_ID}.crt")
DEVICE_KEY = os.environ.get("MQTT_KEY", f"certs/{DEVICE_ID}.key")
TELEMETRY_TOPIC = f"homesense/{DEVICE_ID}/telemetry"
COMMAND_TOPIC = f"homesense/{DEVICE_ID}/commands"
INTERVAL_SECONDS = 5

temperature = 21.0
heater_on = False


def on_connect(client, userdata, flags, reason_code, properties):
    if reason_code.is_failure:
        print("Connection failed:", reason_code)
        return
    print(f"Connected to MQTT broker over TLS ({BROKER_HOST}:{BROKER_PORT})")
    client.subscribe(COMMAND_TOPIC)
    print("Listening for commands on", COMMAND_TOPIC)


def on_message(client, userdata, msg):
    global heater_on
    payload = msg.payload.decode().strip()
    try:
        command = json.loads(payload)["command"]
    except (ValueError, KeyError, TypeError):
        command = payload  # plain text such as heater_on is accepted too

    if command == "heater_on":
        heater_on = True
    elif command == "heater_off":
        heater_on = False
    else:
        print("Unknown command ignored:", command)
        return
    print("Command received:", command, flush=True)


client = mqtt.Client(
    mqtt.CallbackAPIVersion.VERSION2, client_id=f"homesense-{DEVICE_ID}"
)
client.tls_set(
    ca_certs=CA_CERT,
    certfile=DEVICE_CERT,
    keyfile=DEVICE_KEY,
    tls_version=ssl.PROTOCOL_TLS_CLIENT,
)
client.on_connect = on_connect
client.on_message = on_message
client.connect_async(BROKER_HOST, BROKER_PORT)  # keeps retrying until the broker is up
client.loop_start()

print("MQTT device simulator started. Press Ctrl+C to stop.")

try:
    while True:
        # simulate the sensors
        if heater_on:
            temperature += 0.3
        else:
            temperature -= 0.1
        temperature += random.uniform(-0.1, 0.1)
        temperature = max(15, min(28, temperature))

        reading = {
            "deviceId": DEVICE_ID,
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "temperature": round(temperature, 1),
            "humidity": round(random.uniform(40, 55), 1),
            "motion": random.choice([True, False]),
            "heaterOn": heater_on,
        }

        # send the reading to the broker
        client.publish(TELEMETRY_TOPIC, json.dumps(reading), qos=1)
        print("Sent:", reading, flush=True)
        time.sleep(INTERVAL_SECONDS)
except KeyboardInterrupt:
    print("Stopping simulator")
finally:
    client.loop_stop()
    client.disconnect()