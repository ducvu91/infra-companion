#!/bin/sh
# Access Log Analyzer: read-only, writes nothing.
#   $1     path of the access log
#   lines  how many lines from the end to analyse (default 50000)
#   only   run just this section (1-7); unset = all sections
# Prints "@@SECTION n@@" before each section and "@@DONE <lines read>@@" at the end.
# Every command that reads input gets it from a pipe or a file: this script itself arrives on stdin
# (sh -s), so a bare command reading stdin would swallow the rest of the script.

LOG="$1"
N="${lines:-50000}"
ONLY="${only:-}"

case "$N" in
  '' | *[!0-9]*) echo "@@ERROR bad-lines@@"; exit 2 ;;
esac
if [ -z "$LOG" ] || [ ! -r "$LOG" ]; then
  echo "@@ERROR unreadable@@"
  exit 3
fi

sample() { tail -n "$N" "$LOG"; }
want() { [ -z "$ONLY" ] || [ "$ONLY" = "$1" ]; }

# Standard combined log: IP is field 1. Some setups put "vhost:port" first, shifting every field by
# one; detect that from the first line. Time is cut at "[" and the user agent at '"', so neither
# depends on the shift.
O=$(sample | awk 'NR==1 { o = 1; if ($1 ~ /^[0-9a-fA-F.:]+$/) o = 0; print o; exit }')
[ -n "$O" ] || O=0

if want 1; then
  echo "@@SECTION 1@@"
  sample | awk -v o="$O" '{ print $(1+o) }' | sort | uniq -c | sort -rn | head -15
fi
if want 2; then
  echo "@@SECTION 2@@"
  sample | awk -F'[' '{ print substr($2, 1, 17) }' | uniq -c | tail -30
fi
if want 3; then
  echo "@@SECTION 3@@"
  sample | awk -v o="$O" '{ u = $(7+o); if (o > 0) u = $1 u; print u }' | sort | uniq -c | sort -rn | head -15
fi
if want 4; then
  echo "@@SECTION 4@@"
  sample | awk -F'"' '{ print $6 }' | sort | uniq -c | sort -rn | head -10
fi
if want 5; then
  echo "@@SECTION 5@@"
  sample | awk -v o="$O" '{ print $(9+o) }' | sort | uniq -c | sort -rn | head -10
fi
if want 6; then
  echo "@@SECTION 6@@"
  IP=$(sample | awk -v o="$O" '{ print $(1+o) }' | sort | uniq -c | sort -rn | awk 'NR == 1 { print $2 }')
  echo "IP $IP"
  sample | awk -v o="$O" -v ip="$IP" '$(1+o) == ip { u = $(7+o); if (o > 0) u = $1 u; print u }' | sort | uniq -c | sort -rn | head -10
fi
if want 7; then
  echo "@@SECTION 7@@"
  # Only logs that end lines with "ASN_ORGANIZATION: <name>" have this; others print nothing here.
  sample | awk -F'ASN_ORGANIZATION: ' 'NF > 1 { print $2 }' | sort | uniq -c | sort -rn | head -15
fi

echo "@@DONE $(sample | wc -l | tr -d ' ')@@"
