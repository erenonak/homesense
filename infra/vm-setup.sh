#!/bin/bash
# Installs Docker on an Ubuntu 24.04 VM and prepares HomeSense in /opt/homesense.
# Usage: sudo bash vm-setup.sh <public-ip-of-the-vm>
set -e
IP="$1"
[ -n "$IP" ] || { echo "Usage: sudo bash vm-setup.sh <public-ip>"; exit 1; }

apt-get update -y
apt-get install -y docker.io docker-compose-v2 git openssl
systemctl enable --now docker

[ -d /opt/homesense ] || git clone https://github.com/erenonak/homesense.git /opt/homesense
cd /opt/homesense

# the HTTPS certificate has to contain the public IP of the VM
sed -i "/^server_cert api/s/IP:127.0.0.1\"/IP:127.0.0.1,IP:$IP\"/" certs/generate-certs.sh
sh certs/generate-certs.sh

[ -f .env ] || cp .env.example .env
echo "Now fill in /opt/homesense/.env and run: docker compose up -d --build"
