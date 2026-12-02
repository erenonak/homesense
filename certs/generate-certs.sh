#!/bin/sh
# Creates a small private CA and all certificates HomeSense needs.
#   ca.crt / ca.key                 - our own certificate authority
#   mosquitto.crt / mosquitto.key   - MQTT broker server cert (MQTTS)
#   homesense-backend.crt / .key    - client cert of the Flask backend (mTLS)
#   livingroom-01.crt / .key        - client cert of the device (mTLS)
#   api.crt / api.key               - HTTPS cert for the REST API
# Run from the project root:   sh certs/generate-certs.sh
# or on Windows with Docker:   docker run --rm -v "%cd%\certs:/certs" alpine sh -c "apk add -q openssl && sh /certs/generate-certs.sh"
set -e
cd "$(dirname "$0")"
DAYS=365
TMP=$(mktemp -d)   # csr/ext/srl files go here, not into the project

openssl req -x509 -newkey rsa:2048 -nodes -days $DAYS \
  -keyout ca.key -out ca.crt -subj "/CN=HomeSense CA"

server_cert() { # name, SANs
  openssl req -newkey rsa:2048 -nodes -keyout "$1.key" -out "$TMP/$1.csr" -subj "/CN=$1"
  printf "subjectAltName=%s\nextendedKeyUsage=serverAuth\n" "$2" > "$TMP/$1.ext"
  openssl x509 -req -in "$TMP/$1.csr" -CA ca.crt -CAkey ca.key -CAcreateserial -CAserial "$TMP/ca.srl" \
    -days $DAYS -out "$1.crt" -extfile "$TMP/$1.ext"
}

client_cert() { # name (= CN, used as MQTT username by mosquitto)
  openssl req -newkey rsa:2048 -nodes -keyout "$1.key" -out "$TMP/$1.csr" -subj "/CN=$1"
  printf "extendedKeyUsage=clientAuth\n" > "$TMP/$1.ext"
  openssl x509 -req -in "$TMP/$1.csr" -CA ca.crt -CAkey ca.key -CAcreateserial -CAserial "$TMP/ca.srl" \
    -days $DAYS -out "$1.crt" -extfile "$TMP/$1.ext"
}

server_cert mosquitto "DNS:mosquitto,DNS:localhost,IP:127.0.0.1"
server_cert api "DNS:backend,DNS:localhost,IP:127.0.0.1"
client_cert homesense-backend
client_cert livingroom-01

chmod 644 *.crt *.key   # containers run as other users and need to read them
rm -rf "$TMP"
echo "Certificates created in $(pwd)"
