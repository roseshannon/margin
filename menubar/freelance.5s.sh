#!/bin/bash
# <xbar.title>Margin timer</xbar.title>
# <xbar.desc>Start and stop the Margin app's timer from the menu bar.</xbar.desc>
# <swiftbar.hideAbout>true</swiftbar.hideAbout>
# <swiftbar.hideRunInTerminal>true</swiftbar.hideRunInTerminal>
# <swiftbar.hideDisablePlugin>true</swiftbar.hideDisablePlugin>
# <swiftbar.hideSwiftBar>true</swiftbar.hideSwiftBar>
#
# Talks to the Margin app through ~/FreelanceTimer: reads status.txt (written by the app) and drops one small
# file per click into commands/ (picked up by the app within a few seconds).

set -euo pipefail

DIR="$HOME/FreelanceTimer"
STATUS="$DIR/status.txt"
CMDS="$DIR/commands"
PENDING="$DIR/.pending"
now() { date +%Y-%m-%dT%H:%M:%S; }

# A click: leave a command for the app, and remember it so the menu shows it straight away.
action="${1:-}"
if [ "$action" = "stop" ] || [ "$action" = "start" ]; then
  mkdir -p "$CMDS"
  f="$CMDS/$(date +%s)-$RANDOM"
  if [ "$action" = "stop" ]; then echo "stop $(now)" > "$f.part"; else echo "start ${2:-} $(now)" > "$f.part"; fi
  mv "$f.part" "$f.txt"
  echo "$action $(date +%s) ${3:-}" > "$PENDING"
  exit 0
fi

field() { grep -m1 "^$1=" "$STATUS" 2>/dev/null | cut -d= -f2- || true; }

if [ ! -f "$STATUS" ]; then
  echo "| sfimage=timer"
  echo "---"
  echo "Waiting for the Margin app"
  echo "Keep Imbue Studio open; the first update takes a few seconds."
  exit 0
fi

age=$(( $(date +%s) - $(stat -f %m "$STATUS") ))
state=$(field state)

# Right after a click, show what was asked for until the app confirms it (or 20 seconds pass).
if [ -f "$PENDING" ]; then
  read -r p_what p_at p_label < "$PENDING"
  if [ "$(stat -f %m "$STATUS")" -gt "$p_at" ] || [ $(( $(date +%s) - p_at )) -gt 20 ]; then
    rm -f "$PENDING"
  else
    if [ "$p_what" = "stop" ]; then echo "Stopping… | sfimage=timer"; else echo "Starting… | sfimage=timer"; fi
    echo "---"
    echo "Sending to the Margin app…"
    exit 0
  fi
fi

if [ "$state" = "running" ]; then
  start=$(field start)
  start_s=$(date -j -f "%Y-%m-%dT%H:%M:%S" "$start" +%s 2>/dev/null || date +%s)
  secs=$(( $(date +%s) - start_s )); [ $secs -lt 0 ] && secs=0
  clock=$(printf "%d:%02d" $((secs / 3600)) $(((secs % 3600) / 60)))
  client=$(field client); desc=$(field description); contract=$(field contract)
  label="${client:-Timer}"
  echo "$label · $clock | sfimage=timer.circle.fill sfcolor=#5b6cf0"
  echo "---"
  [ -n "$desc" ] && echo "$desc | color=#9b9ca8"
  echo "${client}${contract:+ / $contract} · $clock | color=#9b9ca8"
  echo "Stop timer | bash=\"$0\" param1=stop terminal=false refresh=true sfimage=stop.circle"
  echo "---"
  echo "Switch to"
else
  echo "| sfimage=timer"
  echo "---"
  echo "No timer running | color=#9b9ca8"
  echo "---"
  echo "Start timer on"
fi

found=0
while IFS= read -r line; do
  id="${line%%|*}"; name="${line#*|}"
  echo "$name | bash=\"$0\" param1=start param2=$id terminal=false refresh=true"
  found=1
done < <(grep "^option=" "$STATUS" | cut -d= -f2- || true)
[ $found -eq 0 ] && echo "Add a contract in the Margin app first | color=#9b9ca8"

if [ $age -gt 180 ]; then
  echo "---"
  echo "Not connected: open Imbue Studio to sync | color=#e3a948"
fi
