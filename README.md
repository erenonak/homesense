# HomeSense: Smart Home IoT Project

| | |
|---|---|
| **Project Topic** | HomeSense – smart home monitoring and heater control (IoT + cloud) |
| **Project Members** | Ahmet Eren |
| **GitHub repo** | https://github.com/erenonak/homesense |

> **Update:** after the teacher's feedback the architecture was changed so that the device talks only to the MQTT broker and the Flask backend connects MQTT and the DB. Bonus Task #10 (Security) is also done now. Both are described in [Update: MQTT architecture + Security](#update-mqtt-architecture--security-bonus-task-10) at the end. The sections below show the earlier project tasks.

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

![Container and deployment diagram](docs/c4-diagram.drawio.png)

The HomeSense system consists of these parts:

1. **Backend API** (`backend.py`): a Flask application in a Docker container on the Azure VM. It exposes the REST API, stores the readings and publishes commands.
2. **MQTT broker** (Eclipse Mosquitto): a Docker container on the same Azure VM. The device and the backend talk to each other only through it.
3. **Cloud storage**: Azure Blob Storage, container `readings`. It is a separate managed service.
4. **Smart home device** (`mqtt_simulator.py`): the simulated device. In the demo it runs as a container on the same VM.

The details are in [New architecture](#new-architecture) and [Cloud deployment (Azure VM)](#cloud-deployment-azure-vm). The first version, without MQTT and the VM, is kept in [docs/c4-2-container.png](docs/c4-2-container.png).

The REST API is tested with the **Postman collection** in this repository. The editable diagram source is `docs/homesense.drawio`.

## Cost estimate

See the Azure Pricing Calculator estimate in `docs/azure-estimate.xlsx`. Assumptions: one device sending a reading every 5 seconds, Standard LRS Blob Storage (Hot tier), about 600,000 write and 600,000 read operations per month. The estimated cost is about $4 per month.

A cost calculation for 1000 devices and 300 customers is in [docs/cost-calculation.md](docs/cost-calculation.md).

## Prerequisites

- Python 3.10 or newer
- An Azure account with a Storage account that has a container named `readings`
- Postman (optional, for testing the API)

## Installation

1. Clone the repository:
   ```
   git clone https://github.com/erenonak/homesense.git
   cd homesense
   ```
2. Install the dependencies:
   ```
   pip install -r requirements.txt
   ```
3. Create a file named `config.py` in the project folder with your Azure Storage connection string (Azure Portal → Storage account → Security + networking → Access keys):
   ```python
   CONNECTION_STRING = "your-connection-string-here"
   ```
   `config.py` is listed in `.gitignore`, so the secret is never committed.

## Running the project

Open two terminals in the project folder.

**Terminal 1: start the device simulator**
```
python simulator.py
```
You should see a `Sent: {...}` line every 5 seconds.

**Terminal 2: start the backend**
```
python backend.py
```
The API is now available at `http://127.0.0.1:5000`.

## REST API

| Method | Endpoint | Description |
|---|---|---|
| GET | `/devices/{id}/readings/latest` | Latest sensor reading |
| GET | `/devices/{id}/readings?limit=20` | Last N readings (default 20) |
| POST | `/devices/{id}/commands` | Send a command to the device |

Example command request body:
```json
{ "command": "heater_on" }
```
Allowed commands: `heater_on`, `heater_off`. The simulator picks the command up within a few seconds, and the temperature then rises in the following readings.

## Testing with Postman

The Postman collection `postman/homesense.postman_collection.json` tests the REST API. Import it into Postman (Import → select the file) and start the API first (`docker compose up -d --build`).

| Request | Method | Endpoint | Expected result |
|---|---|---|---|
| Get latest reading | GET | `/devices/{deviceId}/readings/latest` | 200, latest reading |
| Get reading history | GET | `/devices/{deviceId}/readings?limit=10` | 200, list of readings |
| Send command: heater_on | POST | `/devices/{deviceId}/commands` | 201, command echoed back |
| Send command: heater_off | POST | `/devices/{deviceId}/commands` | 201, command echoed back |
| Send invalid command | POST | `/devices/{deviceId}/commands` | 400, error message |

The collection uses two variables, `baseUrl` (default `http://127.0.0.1:5000`) and `deviceId` (default `livingroom-01`), and every request has automated tests. The screenshot shows a successful run of the whole collection:

![Postman collection run](docs/postman-running.png)

## MQTT broker

The MQTT broker is an Eclipse Mosquitto instance running in Docker (`mqtt-broker/`).

Start the broker:
```
cd mqtt-broker
docker compose up -d
```

Topics used by HomeSense:

- `homesense/<deviceId>/telemetry`: sensor readings sent by the device
- `homesense/<deviceId>/commands`: commands sent to the device (e.g. `heater_on`)

Quick test (two terminals):
```
docker exec -it homesense-mqtt mosquitto_sub -t "homesense/#" -v
docker exec homesense-mqtt mosquitto_pub -t "homesense/livingroom-01/telemetry" -m "hello"
```

The screenshot below shows a test message being published and received by the broker:

![MQTT test](docs/mqtt-test.png)

## MQTT device simulator

`mqtt_simulator.py` simulates the smart home device. It connects to the MQTT broker and:

- publishes a reading (temperature, humidity, motion, heater state) every 5 seconds to `homesense/livingroom-01/telemetry`
- subscribes to `homesense/livingroom-01/commands` and switches the simulated heater when it receives `heater_on` or `heater_off`

Run it (the broker must be running first):
```
pip install -r requirements.txt
python mqtt_simulator.py
```

Send a command to the device:
```
docker exec homesense-mqtt mosquitto_pub -t "homesense/livingroom-01/commands" -m "heater_on"
```

The device accepts plain text (`heater_on`, `heater_off`) or JSON (`{"command": "heater_on"}`).

### Demo

**1. Sending the `heater_on` command to the broker**

![Sending the heater_on command](docs/heater-on-command.png)

**2. The device receives the command and the simulated heater is switched on**

![Command received by the device](docs/command-received.png)

**3. Sending `heater_off` switches the heater off again**

![Heater switched off](docs/heater-off.png)

The broker listens on port 1883 and allows anonymous connections, which is fine for a local demo but should be replaced by username/password or TLS in production.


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
- `commands/livingroom-01.json`: the latest command for the device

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

Blob Storage was chosen because the readings are small, append-only JSON documents that are only read in simple ways (latest reading, last N readings), and it is the cheapest option for this workload (see the cost estimate above). The application accesses the storage with a connection string kept in `config.py`, which is not committed to the repository.

The screenshots show the storage account, the container with the stored readings, and the content of one reading:

![Storage account overview](docs/azure-storage-overview.png)

![Readings in the container](docs/azure-blob-container.png)

![Content of a stored reading](docs/azure-blob-content.png)

## Infrastructure as code

The Azure infrastructure (storage account and the `readings` blob container) is defined with **Bicep** in `infra/main.bicep`. The MQTT broker is defined in `mqtt-broker/docker-compose.yml`.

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


## REST API server (Docker)

The REST API (`backend.py`, Flask served by Gunicorn) runs in a Docker container. The image is defined in `Dockerfile` and started with `docker-compose.yml`.

Create a file named `.env` in the project folder with the Azure Storage connection string (it is listed in `.gitignore` and never committed):
```
CONNECTION_STRING=your-connection-string-here
```

Build and start the server:
```
docker compose up -d --build
```
The API is available at `http://127.0.0.1:5000`. Stop it with `docker compose down`.

![Running container](docs/docker-ps.png)

![API response](docs/backend-api-response.png)

---

## Update: MQTT architecture + Security (Bonus Task #10)

### New architecture

New container diagram (as asked by the teacher):

![New container diagram](docs/c4-diagram.drawio.png)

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
2. **MQTT broker** (Eclipse Mosquitto): runs in Docker on the Azure VM, between the device and the backend.
3. **Backend** (`backend.py`, Flask + Gunicorn):
   - subscribes to `homesense/+/telemetry` and saves every reading in the DB (MQTT → DB)
   - reads readings from the DB for the REST API (Flask → DB)
   - publishes commands from the REST API to MQTT (Flask → MQTT → device)
4. **DB**: Azure Blob Storage, container `readings`.
5. **Customer / Postman**: uses only the REST API of the backend.

The editable diagram source is `docs/homesense.drawio`.

The old `simulator.py` (device writing directly to Blob Storage) and the separate `mqtt-broker/` folder (plain 1883, anonymous) are kept in the repo only for the earlier tasks described above. The current system does not use them: `docker-compose.yml` starts the secured broker, the backend and `mqtt_simulator.py`.

### Security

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

### Installation and running (new)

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

### Cloud deployment (Azure VM)

The backend and the MQTT broker run in the cloud on an **Azure VM** (Ubuntu 24.04), started with Docker Compose. The readings go to **Azure Blob Storage**, which is a separate managed service. For the demo the device simulator runs as a container on the same VM. A real device would be at home and connect to the broker over MQTTS.

1. Create the VM and open port 5000 for the REST API (Azure CLI or Cloud Shell):
   ```
   az group create -n homesense-vm-rg -l swedencentral
   az network public-ip create -g homesense-vm-rg -n hs-ip --sku Standard --allocation-method Static
   az vm create -g homesense-vm-rg -n hs-vm --image Ubuntu2404 --size Standard_B2ls_v2 \
     --public-ip-address hs-ip --admin-username azureuser --generate-ssh-keys
   az network nsg rule create -g homesense-vm-rg --nsg-name hs-vmNSG -n allow5000 \
     --priority 1100 --destination-port-ranges 5000 --protocol Tcp --access Allow
   ```
2. On the VM, run [`infra/vm-setup.sh`](infra/vm-setup.sh) with the public IP. It installs Docker, clones the repo and creates the certificates:
   ```
   curl -O https://raw.githubusercontent.com/erenonak/homesense/main/infra/vm-setup.sh
   sudo bash vm-setup.sh <public-ip>
   ```
3. Fill in `/opt/homesense/.env` and start everything:
   ```
   cd /opt/homesense
   sudo docker compose up -d --build
   ```
4. Open `https://<public-ip>:5000/`. To check it quickly: `curl -k https://<public-ip>:5000/health`.

Port 8883 is not open to the internet in this setup, because the simulator is on the same VM. For a device outside the VM, port 8883 has to be opened and the VM address added to the broker certificate.

Delete everything after the demo: `az group delete -n homesense-vm-rg`.

### REST API (new, with JWT)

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

### Testing with Postman (new)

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

### Folder structure

```
backend.py            Flask REST API + MQTT subscriber/publisher
mqtt_simulator.py     the device (MQTTS + client certificate)
docker-compose.yml    mosquitto + backend + device
start.bat / stop.bat  start / stop everything on Windows
mtlstest.bat          tests MQTTS + mTLS (with cert / without cert / plain 1883)
mosquitto/config/     mosquitto.conf + acl
certs/                generate-certs.sh (keys and certs are generated, not committed)
infra/main.bicep      Azure Storage account + container
infra/vm-setup.sh     prepares the Azure VM (Docker, certificates)
postman/              Postman collection
docs/                 diagrams, screenshots, business context, cost files
```

---

## Web Dashboard (Demo)

The backend also serves a one-page web dashboard at **https://localhost:5000/** (also `/dashboard`). It is a static page (`dashboard/`) that uses the same REST API as Postman: it signs in with `POST /auth/login` and sends the JWT with every request. Nothing in the API, the data format or the simulator was changed for it.

- Live temperature, humidity and motion. The page asks `/readings/latest` every 3 seconds and loads the last 60 readings once at start.
- **Heater power** switch: sends `heater_on` / `heater_off` to `POST /devices/{id}/commands`. It then waits until the device reports the new `heaterOn` value in its telemetry, so the switch shows what the device really did.
- Chart of the last 5 minutes. Orange areas mark readings where the heater was on.
- **Live API inspector** (bottom bar, click to open): every `GET` / `POST` the page sends, with status code, time and raw JSON. The password and the token are masked.
- Another device: `https://localhost:5000/?device=<deviceId>`.

**Heater on:** the room heats up to 28 °C, and the chart marks the heater-on readings in orange.

![Dashboard with the heater on](docs/dashboard-heater-on.png)

**Heater off:** the device reports `heaterOn: false` and the temperature falls slowly.

![Dashboard with the heater off](docs/dashboard-heater-off.png)

### Running the dashboard

1. Start the system as described in [Installation and running (new)](#installation-and-running-new) (`start.bat` or `docker compose up -d --build`).
2. Open **https://localhost:5000/**. `start.bat` opens it automatically.
   The HTTPS certificate is signed by the project's own CA (`certs/ca.crt`), so the browser shows a warning the first time. For a local test you can continue to `localhost`.
3. Sign in with `API_USER` / `API_PASSWORD` from your `.env`.

The page loads its fonts (Google Fonts) and Chart.js from a CDN, so it needs internet access.
