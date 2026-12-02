# HomeSense: Smart Home IoT Project

| | |
|---|---|
| **Project Topic** | HomeSense – smart home monitoring and heater control (IoT + cloud) |
| **Project Members** | Ahmet |
| **GitHub repo** | https://github.com/erenonak/homesense |

HomeSense is a small IoT system that collects temperature, humidity and motion data from a (simulated) smart home device, stores it in the cloud, and exposes it through a REST API. The user can also send commands (e.g. heater on/off) back to the device.

## Business outline

Homeowners want to keep an eye on the comfort and energy use of their home, even when they are away. HomeSense gives them a simple way to see current and historical sensor data and to control a heater remotely. Because everything is exposed through a REST API, other applications (mobile apps, dashboards) can integrate with it easily.

The full business context (use cases, user stories, scope) is in [docs/business-context.md](docs/business-context.md).

### User stories

- As a **homeowner**, I want to see my home's current temperature and humidity so that I can check comfort levels remotely.
- As a **homeowner**, I want to view historical sensor data so that I can analyze trends and reduce energy usage.
- As a **homeowner**, I want to send a command (e.g. heater on/off) to my device so that I can control my home when I am away.
- As a **developer**, I want clear REST API documentation so that I can easily integrate the IoT device with other applications.

## Architecture

The architecture follows the [C4 model](https://c4model.com/).

### System Context diagram

![System Context diagram](docs/c4-1-system-context.png)

### Container diagram

![Container diagram](docs/c4-2-container.png)

```
              Customer / Postman
                     │  HTTPS + JWT
┌────────────────────▼──────── Cloud ──────────────────┐
│   Flask backend ◄────── MQTTS (mTLS) ──────► MQTT     │
│        │                                  broker      │
│        ▼                                     ▲        │
│   DB (Azure Blob Storage)                    │        │
└──────────────────────────────────────────────┼────────┘
                                               │ MQTTS (mTLS)
                                            Device
```

The HomeSense system consists of these containers:

1. **Device** (`mqtt_simulator.py`): the simulated smart home device. It talks **only to the MQTT broker**. Every 5 seconds it publishes a reading to `homesense/<deviceId>/telemetry`, and it listens for commands on `homesense/<deviceId>/commands`.
2. **MQTT broker** (Eclipse Mosquitto): runs in the cloud between the device and the backend.
3. **Backend** (`backend.py`, Flask + Gunicorn):
   - subscribes to `homesense/+/telemetry` and saves every reading in the DB (MQTT → DB)
   - reads readings from the DB for the REST API (Flask → DB)
   - publishes commands from the REST API to MQTT (Flask → MQTT → device)
4. **DB**: Azure Blob Storage, container `readings`.
5. **Customer / Postman**: uses only the REST API of the backend.

The editable diagram source is `docs/homesense.drawio`.

## Security

| What | How |
|---|---|
| **TLS – MQTTS** | Mosquitto only listens on **8883** with TLS 1.2+. Plain port 1883 is not used anymore. |
| **mTLS – MQTTS** | `require_certificate true`: every client (device and backend) needs its own certificate signed by our CA. A client with no certificate, or with a certificate from another CA, is rejected. The certificate CN becomes the MQTT username (`use_identity_as_username`). |
| **ACL** | `mosquitto/config/acl`: a device can only publish its own telemetry and read its own commands. The backend can read all telemetry and write commands. |
| **TLS – HTTPS** | Gunicorn serves the REST API over HTTPS (`certs/api.crt`). |
| **JWT** | `POST /auth/login` returns a signed JWT ([jwt.io](https://www.jwt.io/), HS256, valid for 60 min). Every `/devices/...` endpoint needs `Authorization: Bearer <token>`, otherwise it returns 401. |
| **Secrets** | Secrets live in `.env`, which is not committed (`.env.example` shows the format). Private keys in `certs/` are not committed either. |

Certificates are created with `certs/generate-certs.sh`. It builds our own small CA plus the broker, API, backend and device certificates.

### mTLS test

`mtlstest.bat` (run it while the system is up) tries three connections to the broker:

1. The device **with** its own client certificate → connected (CONNACK 0, TLS 1.3).
2. A client **without** a certificate → rejected by the broker ("certificate required" / "peer did not return a certificate").
3. Plain MQTT on port **1883** → refused, because there is no plain listener anymore.

![mTLS test](docs/mtlstest.png)

## Cost estimate


See the Azure Pricing Calculator estimate in `docs/azure-estimate.xlsx`. Assumptions: one device sending a reading every 5 seconds, Standard LRS Blob Storage (Hot tier), about 600,000 write and 600,000 read operations per month. The estimated cost is about $4 per month.

A cost calculation for 1000 devices and 300 customers is in [docs/cost-calculation.md](docs/cost-calculation.md).

## Prerequisites

- Docker Desktop
- An Azure Storage account with a container named `readings` (see *Infrastructure as code*)
- Postman (for testing the API)

## Installation and running

1. Clone the repository:
   ```
   git clone https://github.com/erenonak/homesense.git
   cd homesense
   ```
2. Create the certificates (once):
   ```
   docker run --rm -v "%cd%\certs:/certs" alpine sh -c "apk add -q openssl && sh /certs/generate-certs.sh"
   ```
   (PowerShell: use `${PWD}\certs` instead of `%cd%\certs`. On Linux / Git Bash: `sh certs/generate-certs.sh`.)
3. Copy `.env.example` to `.env` and fill in `CONNECTION_STRING`, `JWT_SECRET` and `API_PASSWORD`. Get the connection string from Azure Portal → Storage account → Security + networking → Access keys.
4. Start everything. On Windows you can just double-click `start.bat` (and `stop.bat` to stop it):
   ```
   docker compose up -d --build
   docker compose logs -f
   ```
   This starts `mosquitto` (port 8883), `backend` (https://localhost:5000) and `device` (the simulator).

Without `CONNECTION_STRING`, the backend saves the readings to a local `data/` folder. This is only for testing.

## REST API

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| GET | `/health` | – | Status, and whether MQTT is connected |
| POST | `/auth/login` | – | Body `{"username": "...", "password": "..."}` → JWT |
| GET | `/devices/{id}/readings/latest` | Bearer | Latest sensor reading |
| GET | `/devices/{id}/readings?limit=20` | Bearer | Last N readings (default 20) |
| POST | `/devices/{id}/commands` | Bearer | Send a command to the device (over MQTT) |

Example command request body:
```json
{ "command": "heater_on" }
```
Allowed commands: `heater_on`, `heater_off`. The backend publishes the command to `homesense/{id}/commands`, the device switches the heater, and the temperature rises in the following readings.

## Testing with Postman

Import `postman/homesense.postman_collection.json` into Postman.

1. In Settings → Certificates → CA certificates, add `certs/ca.crt`. The HTTPS certificate is signed by our own CA.
2. Set the collection variable `password` to your `API_PASSWORD`.
3. Run **Login (get JWT)** first. It saves the token, and all the other requests use it automatically as a Bearer token.

| Request | Method | Endpoint | Expected result |
|---|---|---|---|
| Login (get JWT) | POST | `/auth/login` | 200, JWT token |
| Get latest reading | GET | `/devices/{deviceId}/readings/latest` | 200, latest reading |
| Get reading history | GET | `/devices/{deviceId}/readings?limit=10` | 200, list of readings |
| Send command: heater_on | POST | `/devices/{deviceId}/commands` | 201, command echoed back |
| Send command: heater_off | POST | `/devices/{deviceId}/commands` | 201, command echoed back |
| Send invalid command | POST | `/devices/{deviceId}/commands` | 400, error message |
| Get latest reading without token | GET | `/devices/{deviceId}/readings/latest` | 401 |

Result of the whole collection (12/12 tests passed, HTTPS with SSL verification on):

![Postman collection run](docs/postmantest.png)

## Data storage


HomeSense stores its data in **Azure Blob Storage**.

| Setting | Value |
|---|---|
| Service | Azure Storage account (Standard performance, general-purpose v2) |
| Region | Poland Central |
| Redundancy | Locally-redundant storage (LRS) |
| Access tier | Hot |
| Container | `readings` (private access) |

Blob layout inside the `readings` container:

- `livingroom-01/<timestamp>.json`: one JSON file per sensor reading
- `commands/livingroom-01.json`: the latest command sent to the device (the command itself goes over MQTT)

Example reading:
```json
{
  "deviceId": "livingroom-01",
  "timestamp": "2026-11-03T23:30:52.122961+00:00",
  "temperature": 21.0,
  "humidity": 54.5,
  "motion": false,
  "heaterOn": false
}
```

Blob Storage was chosen because the readings are small, append-only JSON documents that are only read in simple ways (latest reading, last N readings), and it is the cheapest option for this workload (see the cost estimate above). Only the backend talks to the storage. It uses the connection string from `.env`, which is not committed to the repository. The device never touches the storage directly; it only talks MQTT.

The screenshots show the storage account, the container with the stored readings, and the content of one reading:

![Storage account overview](docs/azure-storage-overview.png)

![Readings in the container](docs/azure-blob-container.png)

![Content of a stored reading](docs/azure-blob-content.png)

## Infrastructure as code


The Azure infrastructure (storage account and the `readings` blob container) is defined with **Bicep** in `infra/main.bicep`. The MQTT broker, the backend and the device are defined in `docker-compose.yml`.

Deploy the Azure resources (Azure CLI or Azure Cloud Shell):
```
az group create --name homesense-iac-rg --location polandcentral
az deployment group create --resource-group homesense-iac-rg --template-file infra/main.bicep
```

The template creates a Standard LRS storage account (Hot tier, TLS 1.2, no public blob access) and a private container named `readings`. The storage account name is generated from a prefix and a unique suffix because storage account names must be globally unique.

Remove the resources again:
```
az group delete --name homesense-iac-rg
```

The screenshots show the successful deployment and the resources created in Azure:

![Bicep deployment](docs/bicep-deployment.png)

![Resources created in Azure](docs/azure-resource-group.png)

## Folder structure

```
backend.py            Flask REST API + MQTT subscriber/publisher
mqtt_simulator.py     the device (MQTTS + client certificate)
docker-compose.yml    mosquitto + backend + device
start.bat / stop.bat  start / stop everything on Windows
mtlstest.bat          tests MQTTS + mTLS (with cert / without cert / plain 1883)
mosquitto/config/     mosquitto.conf + acl
certs/                generate-certs.sh (keys and certs are generated, not committed)
infra/main.bicep      Azure Storage account + container
postman/              Postman collection
docs/                 diagrams, screenshots, business context, cost files
```
