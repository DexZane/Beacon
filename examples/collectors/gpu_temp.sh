#!/bin/sh
# Beacon custom collector example: reports GPU or host thermal temperature as JSON.
# Place in /etc/beacon/collectors.d/ and chmod +x.

set -eu

temp=""
label="GPU Temperature"

if command -v nvidia-smi >/dev/null 2>&1; then
  temp=$(nvidia-smi --query-gpu=temperature.gpu --format=csv,noheader,nounits 2>/dev/null | head -n 1 | tr -d '[:space:]' || true)
fi

if [ -z "$temp" ] && [ -r /sys/class/thermal/thermal_zone0/temp ]; then
  raw=$(cat /sys/class/thermal/thermal_zone0/temp 2>/dev/null | tr -d '[:space:]' || true)
  case "$raw" in
    ''|*[!0-9]*) ;;
    *)
      temp=$(awk "BEGIN { printf \"%.1f\", $raw / 1000 }")
      label="Host Thermal Zone 0"
      ;;
  esac
fi

if [ -z "$temp" ]; then
  # Fallback sample value when no GPU or Linux thermal sysfs is present.
  temp="42.0"
  label="GPU Temperature (Simulated)"
fi

printf '{"gpu_temp":{"value":%s,"unit":"C","label":"%s","group":"hardware"}}\n' "$temp" "$label"
