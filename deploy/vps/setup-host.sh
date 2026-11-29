#!/usr/bin/env bash
# Idempotent host setup for a fresh Ubuntu VPS (tested target: Oracle Always Free, Ubuntu 24.04 ARM).
# Run as the default sudo user; deploy.sh pipes it over SSH on every deploy.
set -euo pipefail

# Small VMs (Oracle's free E2.1.Micro has 1 GB): add swap so Docker + backend + Caddy fit.
mem_kib="$(awk '/MemTotal/ {print $2}' /proc/meminfo)"
if (( mem_kib < 2000000 )) && [[ ! -f /swapfile ]]; then
  sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
  sudo mkswap /swapfile >/dev/null && sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

# Ubuntu Minimal images lack curl.
command -v curl >/dev/null || { sudo apt-get update -q && sudo apt-get install -y -q curl ca-certificates; }

if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER"
fi
sudo systemctl enable --now docker

# Oracle's Ubuntu images ship iptables rules that REJECT everything but SSH; open HTTP/HTTPS
# just before that REJECT rule. (Ports must also be open in the VCN security list.)
open_port() {
  local proto="$1" port="$2"
  if ! sudo iptables -C INPUT -p "$proto" --dport "$port" -m state --state NEW -j ACCEPT 2>/dev/null; then
    local reject_line
    reject_line="$(sudo iptables -L INPUT --line-numbers -n | awk '/REJECT/ {print $1; exit}')"
    sudo iptables -I INPUT "${reject_line:-1}" -p "$proto" --dport "$port" -m state --state NEW -j ACCEPT
  fi
}
open_port tcp 80
open_port tcp 443
open_port udp 443
if command -v netfilter-persistent >/dev/null; then
  sudo netfilter-persistent save >/dev/null
fi

# Security updates install themselves (Ubuntu cloud images ship unattended-upgrades).
if ! dpkg -s unattended-upgrades >/dev/null 2>&1; then
  sudo apt-get update -q && sudo apt-get install -y -q unattended-upgrades
fi

sudo mkdir -p /opt/structable
sudo chown "$USER:$USER" /opt/structable
chmod 700 /opt/structable
