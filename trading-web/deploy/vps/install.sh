#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
#
# Apex Forex Trading on your own server (VPS): one script installs, runs and
# updates the bot. On the server, as root (or with sudo):
#
#   curl -fsSL https://raw.githubusercontent.com/fahad90f/shadow-os/main/trading-web/deploy/vps/install.sh -o apexforex.sh
#   sudo bash apexforex.sh
#
# For Ubuntu 22.04 / 24.04 or Debian 12. It:
#  - installs Node.js 22, git and Caddy (the web server in front of the bot);
#  - asks for the bot's secrets. They are typed on the server only and kept in
#    /etc/apexforex/bot.env, readable by root and the bot's own user (apexbot);
#  - downloads the bot from GitHub, builds it and runs it as the service
#    apexforex-bot (restarted when it stops, and after a reboot);
#  - runs the bot every minute with no page open (apexforex-tick.timer);
#  - every 5 minutes looks for a new version on GitHub, builds it beside the
#    running one and switches only when the new one starts; otherwise the old
#    one keeps running (apexforex-update.timer);
#  - serves https://<domain> with Caddy behind Cloudflare's proxy (SSL mode
#    "Full"): Caddy has its own certificate, so the site works the moment the
#    DNS record points at this server.
# Running it again is safe: it keeps the secrets and refreshes the rest.
#
# Afterwards:  sudo apexforex status | logs | update | rollback | secrets
#              sudo apexforex lock (web ports for Cloudflare only) | unlock
set -euo pipefail
umask 022

# ---- settings (first install: from the environment; then /etc/apexforex/deploy.conf)
CONF_DIR=/etc/apexforex
CONF_FILE=$CONF_DIR/deploy.conf
ENV_FILE=$CONF_DIR/bot.env
TICK_HEADER=$CONF_DIR/tick-header
APP=/opt/apexforex
STATE=/var/lib/apexbot
SVC_USER=apexbot
SELF=/usr/local/sbin/apexforex
LOCK=/run/apexforex.lock
SUPABASE_DEFAULT=https://txulmksyyhzvjaeakllb.supabase.co
ACCOUNTS_DEFAULT=fahad,5m,15m

if [ -r "$CONF_FILE" ]; then
  # shellcheck disable=SC1090
  . "$CONF_FILE"
fi
DOMAIN=${APEX_DOMAIN:-${DOMAIN:-trading.apexacademypk.com}}
REPO=${APEX_REPO:-${REPO:-https://github.com/fahad90f/shadow-os.git}}
BRANCH=${APEX_BRANCH:-${BRANCH:-main}}
PORT=${APEX_PORT:-${PORT:-3000}}
BASE=/trading

say()  { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mxx\033[0m %s\n' "$*" >&2; exit 1; }
need_root() { [ "$(id -u)" -eq 0 ] || die "Run it as root: sudo bash $0 ${1:-}"; }
stamp() { date -u +%Y-%m-%dT%H:%M:%SZ; }

# ---- system packages ---------------------------------------------------------------
check_os() {
  [ -r /etc/os-release ] || die "Unknown system (no /etc/os-release)."
  # shellcheck disable=SC1091
  . /etc/os-release
  case "${ID:-}:${VERSION_ID:-}" in
    ubuntu:22.04|ubuntu:24.04|ubuntu:24.10|ubuntu:25.04|debian:12|debian:13) ;;
    ubuntu:*|debian:*) warn "${PRETTY_NAME:-$ID} is not tested; going on." ;;
    *) die "This script is for Ubuntu or Debian (found: ${PRETTY_NAME:-unknown})." ;;
  esac
}

ports_free() {
  # Port 80 and 443 must be free for Caddy (or already Caddy's).
  local busy
  command -v ss >/dev/null || return 0
  busy=$(ss -Hltnp 2>/dev/null | awk '$4 ~ /:(80|443)$/ {print $0}' | grep -v '"caddy"' || true)
  if [ -n "$busy" ]; then
    warn "Something else listens on port 80 or 443:"
    printf '%s\n' "$busy" >&2
    die "Stop it first (for example: systemctl disable --now nginx apache2), then run this again."
  fi
}

add_swap() {
  local mem_mb swap_mb
  mem_mb=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
  swap_mb=$(awk '/SwapTotal/ {print int($2/1024)}' /proc/meminfo)
  if [ "$mem_mb" -lt 2500 ] && [ "$swap_mb" -lt 1000 ] && [ ! -e /swapfile ]; then
    say "Memory is ${mem_mb} MB: adding 2 GB of swap, for building the bot"
    fallocate -l 2G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
    swapon /swapfile
    grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
  fi
}

install_packages() {
  say "Installing system packages"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q
  apt-get install -y -q ca-certificates curl git gnupg openssl debian-keyring debian-archive-keyring apt-transport-https >/dev/null

  local major=0
  if command -v node >/dev/null; then major=$(node -p 'process.versions.node.split(".")[0]'); fi
  if [ "$major" -lt 22 ]; then
    say "Installing Node.js 22"
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
    apt-get install -y -q nodejs >/dev/null
  fi
  say "Node.js $(node -v), npm $(npm -v)"

  if ! command -v caddy >/dev/null; then
    say "Installing Caddy"
    curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -q
    apt-get install -y -q caddy >/dev/null
  fi
  say "$(caddy version | cut -d' ' -f1) installed"
}

make_user() {
  if ! id "$SVC_USER" >/dev/null 2>&1; then
    useradd --system --home-dir "$STATE" --create-home --shell /usr/sbin/nologin "$SVC_USER"
  fi
  mkdir -p "$STATE" "$APP/releases"
  chown "$SVC_USER:$SVC_USER" "$STATE" "$APP" "$APP/releases"
}

# ---- secrets -----------------------------------------------------------------------
# One value per line, double-quoted, as systemd's EnvironmentFile reads it.
env_line() {
  local v=$2
  v=${v//\\/\\\\}
  v=${v//\"/\\\"}
  v=${v//\$/\\\$}
  v=${v//\`/\\\`}
  printf '%s="%s"\n' "$1" "$v"
}

ask() { # ask VAR "question" [default] [hidden]
  local answer="" prompt=$2 default=${3:-}
  [ -n "$default" ] && prompt="$prompt [$default]"
  if [ "${4:-}" = hidden ]; then
    read -r -s -p "$prompt: " answer </dev/tty; echo >/dev/tty
  else
    read -r -p "$prompt: " answer </dev/tty
  fi
  answer=${answer:-$default}
  # Pasted values often bring spaces or a line end along.
  answer=$(printf '%s' "$answer" | tr -d '\r\n' | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
  printf -v "$1" '%s' "$answer"
}

supabase_ok() { # url key -> 0 when the key reads the bot's tables
  local code
  code=$(curl -s -o /dev/null -w '%{http_code}' -m 20 -H "apikey: $2" "$1/rest/v1/app_meta?select=*&limit=1" || true)
  [ "$code" = 200 ]
}

write_secrets() {
  mkdir -p "$CONF_DIR"
  chmod 755 "$CONF_DIR"
  if [ -s "$ENV_FILE" ] && [ "${1:-}" != again ]; then
    say "Keeping the secrets in $ENV_FILE (change them with: sudo apexforex secrets)"
  else
    [ -t 0 ] || [ -r /dev/tty ] || die "The secrets are asked on the keyboard: download the script and run it with 'sudo bash apexforex.sh' (not through a pipe)."
    say "The bot's secrets. They stay on this server, in $ENV_FILE."
    echo "  Typing is hidden for the secret ones. Press Enter to leave an optional one empty." >/dev/tty
    local url key oanda admin app nvidia ctid ctsec accounts tries=0
    ask url "Supabase project URL" "$SUPABASE_DEFAULT"
    while :; do
      ask key "Supabase secret key (sb_secret_..., Supabase: Project Settings -> API Keys)" "" hidden
      [ -n "$key" ] || { warn "The Supabase secret key is needed."; continue; }
      if supabase_ok "$url" "$key"; then say "Supabase accepted the key"; break; fi
      tries=$((tries + 1))
      warn "Supabase did not accept that key (or the server cannot reach $url)."
      [ "$tries" -lt 3 ] || { warn "Keeping it anyway; check it later with: sudo apexforex secrets"; break; }
    done
    ask admin "Admin password (ADMIN_PASSWORD, the same as now)" "" hidden
    ask app "Old site password APP_PASSWORD (optional)" "" hidden
    ask oanda "OANDA token (optional; forex prices)" "" hidden
    ask nvidia "NVIDIA API key (optional; the AI desk)" "" hidden
    ask ctid "cTrader client ID (optional)" ""
    ctsec=""
    [ -n "$ctid" ] && ask ctsec "cTrader client secret" "" hidden
    ask accounts "Usernames of the accounts the bot runs, comma-separated (BOT_ACCOUNTS; not timeframes)" "$ACCOUNTS_DEFAULT"

    local cron old_umask
    cron=$(openssl rand -hex 32)
    old_umask=$(umask); umask 027
    {
      echo "# Apex Forex Trading: the bot's settings and secrets ($(stamp))."
      echo "# After a change: sudo systemctl restart apexforex-bot"
      env_line NODE_ENV production
      env_line NEXT_TELEMETRY_DISABLED 1
      env_line SUPABASE_URL "$url"
      env_line SUPABASE_SECRET_KEY "$key"
      [ -n "$admin" ] && env_line ADMIN_PASSWORD "$admin"
      [ -n "$app" ] && env_line APP_PASSWORD "$app"
      [ -n "$oanda" ] && env_line OANDA_TOKEN "$oanda"
      [ -n "$nvidia" ] && env_line NVIDIA_API_KEY "$nvidia"
      [ -n "$ctid" ] && env_line CTRADER_CLIENT_ID "$ctid"
      [ -n "$ctsec" ] && env_line CTRADER_CLIENT_SECRET "$ctsec"
      env_line BOT_ACCOUNTS "$accounts"
      env_line CRON_SECRET "$cron"
    } > "$ENV_FILE.new"
    printf 'Authorization: Bearer %s\n' "$cron" > "$TICK_HEADER.new"
    umask "$old_umask"
    mv -f "$ENV_FILE.new" "$ENV_FILE"
    mv -f "$TICK_HEADER.new" "$TICK_HEADER"
  fi
  # The timer's key follows the secrets file.
  if [ ! -s "$TICK_HEADER" ]; then
    local c
    c=$(sed -n 's/^CRON_SECRET="\(.*\)"$/\1/p' "$ENV_FILE")
    [ -n "$c" ] || { c=$(openssl rand -hex 32); env_line CRON_SECRET "$c" >> "$ENV_FILE"; }
    (umask 027; printf 'Authorization: Bearer %s\n' "$c" > "$TICK_HEADER")
  fi
  chown root:"$SVC_USER" "$ENV_FILE" "$TICK_HEADER"
  chmod 640 "$ENV_FILE" "$TICK_HEADER"
}

save_conf() {
  mkdir -p "$CONF_DIR"
  {
    echo "# Apex Forex Trading: where the bot comes from and where it is served."
    echo "DOMAIN=$DOMAIN"
    echo "REPO=$REPO"
    echo "BRANCH=$BRANCH"
    echo "PORT=$PORT"
  } > "$CONF_FILE"
  chmod 644 "$CONF_FILE"
}

# ---- services ----------------------------------------------------------------------
write_units() {
  local node
  node=$(command -v node)
  cat > /etc/systemd/system/apexforex-bot.service <<EOF
[Unit]
Description=Apex Forex Trading bot (Next.js on 127.0.0.1:$PORT)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$SVC_USER
Group=$SVC_USER
WorkingDirectory=$APP/current
EnvironmentFile=$ENV_FILE
ExecStart=$node $APP/current/node_modules/next/dist/bin/next start -p $PORT -H 127.0.0.1
Restart=always
RestartSec=3
# Next.js ends with 143 when it is stopped (SIGTERM): a normal stop, not a failure.
SuccessExitStatus=143
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true

[Install]
WantedBy=multi-user.target
EOF

  cat > /etc/systemd/system/apexforex-tick.service <<EOF
[Unit]
Description=Apex Forex Trading: run the bot once (the 1-minute timer)
After=apexforex-bot.service

[Service]
Type=oneshot
User=$SVC_USER
ExecStart=$SELF tick
TimeoutStartSec=180
EOF

  cat > /etc/systemd/system/apexforex-tick.timer <<EOF
[Unit]
Description=Apex Forex Trading: run the bot every minute

[Timer]
OnCalendar=*-*-* *:*:02
AccuracySec=1s

[Install]
WantedBy=timers.target
EOF

  cat > /etc/systemd/system/apexforex-update.service <<EOF
[Unit]
Description=Apex Forex Trading: install a new version from GitHub when there is one
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=$SELF update --quiet
TimeoutStartSec=1800
Nice=10
EOF

  cat > /etc/systemd/system/apexforex-update.timer <<EOF
[Unit]
Description=Apex Forex Trading: look for a new version every 5 minutes

[Timer]
OnBootSec=3min
OnUnitInactiveSec=5min
RandomizedDelaySec=30s

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
}

write_caddy() {
  local file=/etc/caddy/Caddyfile new
  new=$(cat <<EOF
# Apex Forex Trading (written by apexforex; your own sites can go below).
# Cloudflare's proxy is in front (SSL mode "Full"): Caddy's own certificate
# ("tls internal") encrypts the way between Cloudflare and this server.
{
	skip_install_trust
}

$DOMAIN {
	tls internal
	encode zstd gzip
	reverse_proxy 127.0.0.1:$PORT
}
EOF
)
  if [ -f "$file" ] && ! grep -q "written by apexforex" "$file"; then
    cp -a "$file" "$file.before-apexforex"
    warn "Your old Caddyfile is saved as $file.before-apexforex"
  fi
  printf '%s\n' "$new" > "$file"
  caddy validate --config "$file" --adapter caddyfile >/dev/null 2>&1 || die "Caddy does not accept $file (caddy validate --config $file)."
  systemctl enable caddy >/dev/null 2>&1 || true
  systemctl reload caddy 2>/dev/null || systemctl restart caddy
}

open_firewall() {
  if [ -f "$CONF_DIR/locked" ]; then
    cmd_lock --quiet   # keep the web ports open to Cloudflare only
  elif command -v ufw >/dev/null && grep -q "Status: active" <<<"$(ufw status 2>/dev/null)"; then
    ufw allow 80/tcp >/dev/null
    ufw allow 443/tcp >/dev/null
    say "Firewall (ufw): ports 80 and 443 open"
  fi
}

# ---- the web ports for Cloudflare only (apexforex lock / unlock) ----------------------
# Cloudflare's addresses (https://www.cloudflare.com/ips/), used when that page
# cannot be read.
CF_V4="173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18 108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 197.234.240.0/22 198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22"
CF_V6="2400:cb00::/32 2606:4700::/32 2803:f800::/32 2405:b500::/32 2405:8100::/32 2a06:98c0::/29 2c0f:f248::/32"

ssh_ports() { # sshd's port(s), and the port of any SSH login open now (22 at least)
  {
    sshd -T 2>/dev/null | awk '$1 == "port" {print $2}'
    ss -Hltnp 2>/dev/null | awk '/"sshd"/ {n = split($4, a, ":"); print a[n]}'
    ss -Htnp state established 2>/dev/null | awk '/"sshd/ {n = split($3, a, ":"); print a[n]}'
    echo 22
  } | grep -E '^[0-9]+$' | sort -un | tr '\n' ' '
}

cf_ranges() { # Cloudflare's current ranges, one per line
  local v4 v6
  v4=$(curl -fsS -m 15 https://www.cloudflare.com/ips-v4 2>/dev/null | tr -d '\r' | grep -E '^[0-9.]+/[0-9]+$' || true)
  v6=$(curl -fsS -m 15 https://www.cloudflare.com/ips-v6 2>/dev/null | tr -d '\r' | grep -E '^[0-9a-fA-F:]+/[0-9]+$' || true)
  # shellcheck disable=SC2086
  [ "$(printf '%s\n' "$v4" | grep -c /)" -ge 10 ] || v4=$(printf '%s\n' $CF_V4)
  # shellcheck disable=SC2086
  [ "$(printf '%s\n' "$v6" | grep -c /)" -ge 5 ] || v6=$(printf '%s\n' $CF_V6)
  printf '%s\n%s\n' "$v4" "$v6"
}

# The number of the first web rule that has to go: 80/443 open to everyone, or
# a Cloudflare rule for a range not in $1 (space separated). Reads
# 'ufw status numbered' on stdin.
web_rule_to_drop() {
  awk -F'[][]' -v keep=" $1 " '
    $2 ~ /^ *[0-9]+ *$/ {
      num = $2 + 0; rule = $3
      if (rule ~ /^ +(80|443|80,443)(\/tcp)?( \(v6\))? +ALLOW IN +Anywhere/) { print num; exit }
      if (rule ~ /# cloudflare/) {
        n = split(rule, f, / +/); src = ""
        for (i = 1; i <= n; i++) if (f[i] ~ /\// && f[i] !~ /tcp/) src = f[i]
        if (index(keep, " " src " ") == 0) { print num; exit }
      }
    }'
}

cmd_lock() {
  need_root
  local quiet=0 ranges keep ports p r n
  [ "${1:-}" = --quiet ] && quiet=1
  if ! command -v ufw >/dev/null; then
    say "Installing the firewall (ufw)"
    apt-get update -q >/dev/null
    DEBIAN_FRONTEND=noninteractive apt-get install -y -q ufw >/dev/null
  fi
  ranges=$(cf_ranges)
  # IPv6 ranges only when ufw handles IPv6.
  grep -q '^IPV6=yes' /etc/default/ufw 2>/dev/null || ranges=$(printf '%s\n' "$ranges" | grep -v :)
  keep=$(printf '%s\n' "$ranges" | tr '\n' ' ')
  ports=$(ssh_ports)
  # SSH first, open to everyone: this login and the next ones stay possible.
  for p in $ports; do ufw allow "$p/tcp" comment 'ssh' >/dev/null; done
  # The web ports for Cloudflare's addresses (ufw skips rules it has).
  local v6_off=0
  for r in $ranges; do
    case $r in *:*) [ $v6_off = 1 ] && continue ;; esac
    if ! ufw allow proto tcp from "$r" to any port 80,443 comment 'cloudflare' >/dev/null 2>&1; then
      case $r in
        *:*) v6_off=1; keep=$(printf '%s\n' $keep | grep -v : | tr '\n' ' ') ;;
        *) warn "The firewall did not take $r." ;;
      esac
    fi
  done
  # Nothing is switched on or closed unless the SSH rule and Cloudflare's IPv4
  # ranges are in. 'ufw show added' lists the rules whether ufw is on or off
  # ('ufw status' lists none while it is off).
  local added
  added=$(ufw show added 2>/dev/null || true)
  for p in $ports; do
    grep -q "allow $p/tcp" <<<"$added" || die "The firewall has no rule for SSH port $p; nothing was changed (ufw show added)."
  done
  if [ "$(grep "comment 'cloudflare'" <<<"$added" | grep -vc :)" -lt 10 ]; then
    die "The firewall did not take Cloudflare's addresses; nothing was changed (ufw show added)."
  fi
  ufw default deny incoming >/dev/null
  ufw default allow outgoing >/dev/null
  ufw --force enable >/dev/null
  # Then the old web rules go: open to everyone, or ranges Cloudflare left
  # ('ufw status numbered' needs ufw on).
  while n=$(ufw status numbered | web_rule_to_drop "$keep"); [ -n "$n" ]; do
    ufw --force delete "$n" >/dev/null
  done
  touch "$CONF_DIR/locked"
  # Cloudflare's list is read again every week.
  cat > /etc/systemd/system/apexforex-lock.service <<UNIT
[Unit]
Description=Apex Forex Trading: keep the web ports open to Cloudflare only
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=$SELF lock --quiet
UNIT
  cat > /etc/systemd/system/apexforex-lock.timer <<UNIT
[Unit]
Description=Apex Forex Trading: read Cloudflare's addresses every week

[Timer]
OnCalendar=weekly
RandomizedDelaySec=6h
Persistent=true

[Install]
WantedBy=timers.target
UNIT
  systemctl daemon-reload
  systemctl enable --now apexforex-lock.timer >/dev/null 2>&1 || true
  if [ $quiet = 0 ]; then
    say "Locked: ports 80 and 443 answer Cloudflare only ($(ufw show added | grep -c "comment 'cloudflare'") firewall rules, ufw $(ufw status | head -1 | cut -d' ' -f2))."
    echo "   SSH stays open to everyone on port(s): $ports"
    echo "   Undo with: sudo apexforex unlock"
  fi
}

cmd_unlock() {
  need_root
  local n
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
  while n=$(ufw status numbered | awk -F'[][]' '$2 ~ /^ *[0-9]+ *$/ && $3 ~ /# cloudflare/ {print $2 + 0; exit}'); [ -n "$n" ]; do
    ufw --force delete "$n" >/dev/null
  done
  rm -f "$CONF_DIR/locked"
  systemctl disable --now apexforex-lock.timer >/dev/null 2>&1 || true
  say "Unlocked: ports 80 and 443 are open to everyone again."
}

# ---- the bot's code ----------------------------------------------------------------
as_bot() { # run a command as the bot's user, in its home
  runuser -u "$SVC_USER" -- env HOME="$STATE" NEXT_TELEMETRY_DISABLED=1 npm_config_update_notifier=false "$@"
}

fetch_code() { # -> prints the newest commit of $BRANCH
  local log=$STATE/git.log
  if [ ! -d "$APP/repo/.git" ]; then
    as_bot git clone -q --filter=blob:none --sparse --branch "$BRANCH" "$REPO" "$APP/repo" >"$log" 2>&1 || { cat "$log" >&2; return 1; }
    as_bot git -C "$APP/repo" sparse-checkout set trading-web >>"$log" 2>&1 || { cat "$log" >&2; return 1; }
  fi
  as_bot git -C "$APP/repo" fetch -q origin "$BRANCH" >"$log" 2>&1 || { cat "$log" >&2; return 1; }
  as_bot git -C "$APP/repo" rev-parse FETCH_HEAD
}

current_sha() { cat "$APP/current/.apex-sha" 2>/dev/null || true; }

build() { # sha -> the release folder, built
  local sha=$1 rel mem heap
  rel=$APP/releases/${sha:0:12}
  if [ -f "$rel/.next/BUILD_ID" ] && [ "$(cat "$rel/.apex-sha" 2>/dev/null)" = "$sha" ]; then
    echo "$rel"; return 0
  fi
  rm -rf "$rel"
  as_bot git -C "$APP/repo" checkout -q --force --detach "$sha" >"$STATE/git.log" 2>&1 || { cat "$STATE/git.log" >&2; return 1; }
  as_bot mkdir -p "$rel"
  as_bot cp -a "$APP/repo/trading-web/." "$rel/"
  mem=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
  heap=$(( mem < 3000 ? 1536 : 3072 ))
  say "Building ${sha:0:12} (a few minutes)" >&2
  if ! as_bot bash -c "cd '$rel' && npm ci --no-audit --no-fund --loglevel=error && NODE_OPTIONS=--max-old-space-size=$heap npx --no-install next build" > "$STATE/build-${sha:0:12}.log" 2>&1; then
    warn "The build of ${sha:0:12} failed: tail -50 $STATE/build-${sha:0:12}.log" >&2
    tail -20 "$STATE/build-${sha:0:12}.log" >&2 || true
    return 1
  fi
  as_bot bash -c "echo '$sha' > '$rel/.apex-sha'"
  echo "$rel"
}

healthy() { # waits up to 90 s for the sign-in page
  local _
  for _ in $(seq 1 45); do
    if [ "$(curl -s -o /dev/null -w '%{http_code}' -m 5 "http://127.0.0.1:$PORT$BASE/login" || true)" = 200 ]; then return 0; fi
    sleep 2
  done
  return 1
}

point() { # name target: an atomic symlink switch
  ln -sfn "$2" "$APP/.$1.tmp"
  mv -Tf "$APP/.$1.tmp" "$APP/$1"
}

switch_to() { # release folder -> 0 when it runs; otherwise back to the old one
  local rel=$1 old=""
  [ -L "$APP/current" ] && old=$(readlink -f "$APP/current")
  point current "$rel"
  systemctl restart apexforex-bot
  if healthy; then
    if [ -n "$old" ] && [ "$old" != "$(readlink -f "$rel")" ]; then point previous "$old"; fi
    # The newest script and services come with the new version.
    if [ -f "$rel/deploy/vps/install.sh" ] && ! cmp -s "$rel/deploy/vps/install.sh" "$SELF"; then
      install -m 755 "$rel/deploy/vps/install.sh" "$SELF"
      "$SELF" refresh >/dev/null || true
    fi
    prune
    return 0
  fi
  warn "The new version does not start; going back."
  journalctl -u apexforex-bot -n 30 --no-pager >&2 || true
  if [ -n "$old" ] && [ -d "$old" ]; then
    point current "$old"
    systemctl restart apexforex-bot
    healthy || warn "The old version does not start either: journalctl -u apexforex-bot"
  fi
  return 1
}

prune() { # keep the running and the previous release
  local keep1 keep2 d
  keep1=$(readlink -f "$APP/current" 2>/dev/null || true)
  keep2=$(readlink -f "$APP/previous" 2>/dev/null || true)
  for d in "$APP"/releases/*; do
    [ -d "$d" ] || continue
    d=$(readlink -f "$d")
    [ "$d" = "$keep1" ] || [ "$d" = "$keep2" ] || rm -rf "$d"
  done
  find "$STATE" -maxdepth 1 -name 'build-*.log' -mtime +7 -delete 2>/dev/null || true
}

# ---- commands ----------------------------------------------------------------------
cmd_install() {
  need_root
  check_os
  ports_free
  add_swap
  install_packages
  make_user
  save_conf
  # This script becomes the 'apexforex' command (the downloaded version's own
  # copy replaces it once the bot runs).
  if [ -f "$0" ] && grep -q "Apex Forex Trading on your own server" "$0"; then install -m 755 "$0" "$SELF"; fi
  write_secrets
  write_units

  say "Downloading the bot from $REPO ($BRANCH)"
  local sha rel
  sha=$(fetch_code)
  rel=$(build "$sha") || die "The bot could not be built; nothing was switched on."
  switch_to "$rel" || die "The bot does not start: journalctl -u apexforex-bot -n 50"
  systemctl enable apexforex-bot >/dev/null 2>&1
  write_caddy
  open_firewall
  systemctl enable --now apexforex-tick.timer apexforex-update.timer >/dev/null 2>&1

  local ip tick
  ip=$(curl -4 -s -m 10 https://api.ipify.org || true)
  [ -n "$ip" ] || ip=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i=1;i<=NF;i++) if ($i=="src") print $(i+1)}')
  # One run now: it shows at once whether the bot reaches Supabase.
  if tick=$(runuser -u "$SVC_USER" -- "$SELF" tick 2>&1); then tick="OK"; else tick="FAILED: $(printf '%s' "$tick" | cut -c1-160) (see: sudo apexforex logs)"; fi
  echo
  say "Done. The bot runs on this server."
  echo "   Version:        ${sha:0:12} ($BRANCH)"
  echo "   Server address: ${ip:-unknown}"
  echo "   Bot service:    $(systemctl is-active apexforex-bot)"
  echo "   1-minute timer: $(systemctl is-active apexforex-tick.timer)"
  echo "   First run:      $tick"
  echo "   Auto-update:    $(systemctl is-active apexforex-update.timer)"
  echo
  echo "   Send this line back: VPS-READY ${ip:-unknown} ${sha:0:12}"
  echo "   Then $DOMAIN can point at ${ip:-this server} (Cloudflare DNS: A record, proxied)."
}

cmd_update() {
  need_root
  local quiet=0 force=0 a
  for a in "$@"; do
    case $a in --quiet) quiet=1 ;; --force) force=1 ;; esac
  done
  exec 9>"$LOCK"
  flock -n 9 || { [ $quiet = 1 ] || warn "An update is already running."; return 0; }
  local sha cur rel
  sha=$(fetch_code)
  cur=$(current_sha)
  if [ "$sha" = "$cur" ] && [ $force = 0 ]; then
    [ $quiet = 1 ] || say "Up to date (${cur:0:12})."
    return 0
  fi
  if [ -f "$STATE/failed-$sha" ] && [ $force = 0 ]; then
    return 0   # this version did not build or start; wait for the next one
  fi
  echo "$(stamp) update ${cur:0:12} -> ${sha:0:12}"
  if ! rel=$(build "$sha"); then
    touch "$STATE/failed-$sha"
    return 1
  fi
  if switch_to "$rel"; then
    rm -f "$STATE"/failed-*
    echo "$(stamp) running ${sha:0:12}"
  else
    touch "$STATE/failed-$sha"
    return 1
  fi
}

cmd_rollback() {
  need_root
  local prev
  prev=$(readlink -f "$APP/previous" 2>/dev/null || true)
  [ -n "$prev" ] && [ -d "$prev" ] || die "There is no previous version."
  local cur
  cur=$(readlink -f "$APP/current")
  point current "$prev"
  point previous "$cur"
  systemctl restart apexforex-bot
  healthy && say "Back to $(cat "$prev/.apex-sha" | cut -c1-12)." || warn "It does not start: journalctl -u apexforex-bot"
  # Do not update straight back to the version that was left.
  touch "$STATE/failed-$(cat "$cur/.apex-sha" 2>/dev/null)"
}

cmd_tick() { # one run of the bot (the timer's job)
  local out code
  out=$(curl -sS -m 170 -H @"$TICK_HEADER" -w '\n%{http_code}' "http://127.0.0.1:$PORT$BASE/api/tick") || { echo "tick: no answer from the bot"; return 1; }
  code=${out##*$'\n'}
  echo "HTTP $code ${out%$'\n'*}" | cut -c1-400
  [ "$code" = 200 ]
}

cmd_status() {
  echo "Version:     $(current_sha | cut -c1-12) (previous: $(cat "$APP/previous/.apex-sha" 2>/dev/null | cut -c1-12))"
  echo "Source:      $REPO ($BRANCH)"
  echo "Address:     https://$DOMAIN$BASE"
  echo "Bot:         $(systemctl is-active apexforex-bot)"
  echo "Web server:  $(systemctl is-active caddy)"
  echo "Timer:       $(systemctl is-active apexforex-tick.timer)"
  echo "Auto-update: $(systemctl is-active apexforex-update.timer)"
  echo "Web ports:   $([ -f "$CONF_DIR/locked" ] && echo "Cloudflare only" || echo "open to everyone")"
  echo "Sign-in page: HTTP $(curl -s -o /dev/null -w '%{http_code}' -m 5 "http://127.0.0.1:$PORT$BASE/login" || true)"
  echo "Last runs:"
  journalctl -u apexforex-tick -n 4 --no-pager -o cat 2>/dev/null | sed 's/^/  /' | cut -c1-200 || true
}

cmd_logs() { # without the session lines of the updater's 'runuser' calls
  journalctl -u apexforex-bot -u apexforex-tick -u apexforex-update -n "$(( ${1:-80} * 2 ))" --no-pager \
    | grep -v 'pam_unix(runuser:session)' | tail -n "${1:-80}" || true
}

cmd_secrets() {
  need_root
  write_secrets again
  systemctl restart apexforex-bot
  healthy && say "The bot restarted with the new secrets." || warn "It does not start: journalctl -u apexforex-bot"
}

cmd_refresh() { need_root; write_units; }

case "${1:-install}" in
  install)  shift || true; cmd_install "$@" ;;
  update)   shift; cmd_update "$@" ;;
  rollback) cmd_rollback ;;
  tick)     cmd_tick ;;
  status)   cmd_status ;;
  logs)     shift; cmd_logs "$@" ;;
  secrets)  cmd_secrets ;;
  refresh)  cmd_refresh ;;
  lock)     shift; cmd_lock "$@" ;;
  unlock)   cmd_unlock ;;
  *) echo "Usage: apexforex [install|status|logs [lines]|update [--force]|rollback|secrets|lock|unlock]"; exit 2 ;;
esac
