@echo off
cd /d "%~dp0"
echo Starting HomeSense (mosquitto + backend + device)...
docker compose up -d --build > logs\compose.txt 2>&1
type logs\compose.txt
echo Waiting 20 seconds for the first readings...
timeout /t 20 /nobreak >nul
docker compose ps > logs\ps.txt 2>&1
docker compose logs --no-color > logs\docker-logs.txt 2>&1
type logs\ps.txt
echo Done. Logs are in the logs folder.
echo Opening the dashboard: https://localhost:5000/
start "" https://localhost:5000/
pause
