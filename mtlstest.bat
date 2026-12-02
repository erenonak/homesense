@echo off
cd /d "%~dp0"
mode con: cols=140 lines=60
title HomeSense mTLS test
(
echo ============================================================
echo  1^) Device WITH its own client certificate  -^>  should CONNECT
echo ============================================================
docker run --rm --network homesense_default -v "%cd%\certs:/certs:ro" eclipse-mosquitto:2 mosquitto_pub -d -h mosquitto -p 8883 --cafile /certs/ca.crt --cert /certs/livingroom-01.crt --key /certs/livingroom-01.key -i mtls-test -t homesense/livingroom-01/telemetry -m "{\"temperature\":21.5,\"humidity\":45.0,\"motion\":false,\"heaterOn\":false}"
echo.
echo ============================================================
echo  2^) Client WITHOUT a certificate  -^>  should be REJECTED
echo ============================================================
docker run --rm --network homesense_default -v "%cd%\certs:/certs:ro" eclipse-mosquitto:2 mosquitto_pub -d -h mosquitto -p 8883 --cafile /certs/ca.crt -i no-cert -t homesense/livingroom-01/telemetry -m hello
echo.
echo ============================================================
echo  3^) Plain MQTT on port 1883 ^(no TLS^)  -^>  should be REFUSED
echo ============================================================
docker run --rm --network homesense_default eclipse-mosquitto:2 mosquitto_pub -d -h mosquitto -p 1883 -i plain -t test -m hello
echo.
echo ============================================================
echo  Broker log ^(mosquitto^)
echo ============================================================
docker compose logs --no-color --tail 12 mosquitto
) > logs\mtlstest.txt 2>&1
type logs\mtlstest.txt
echo.
pause
