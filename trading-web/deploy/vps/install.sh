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
#              sudo apexforex db move (the data to this server's PostgreSQL) | db status | db backup | db restore
#              sudo apexforex harden [--ssh-keys-only]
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
  chown "$SVC_USER:$SVC_USER" "$STATE"
  chown root:root "$APP" "$APP/releases"
  chmod 755 "$APP" "$APP/releases"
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
      env_line SESSION_SECRET "$(openssl rand -hex 32)"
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
  ensure_session_secret >/dev/null || true
  chown root:"$SVC_USER" "$ENV_FILE" "$TICK_HEADER"
  chmod 640 "$ENV_FILE" "$TICK_HEADER"
}

ensure_session_secret() { # SESSION_SECRET in the secrets file; 0 when it was added now
  [ -s "$ENV_FILE" ] || return 1
  grep -qE '^SESSION_SECRET="[0-9a-f]{64}"$' "$ENV_FILE" && return 1
  sed -i '/^SESSION_SECRET=/d' "$ENV_FILE"
  env_line SESSION_SECRET "$(openssl rand -hex 32)" >> "$ENV_FILE"
  return 0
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
  # Other sites on this server keep their own files (the academy site's
  # installer, apexacademy, puts its file there): this file goes on reading them.
  if [ -d /etc/caddy/sites ]; then
    new="$new"$'\n\n# Other sites on this server, one file each.\nimport /etc/caddy/sites/*.caddy'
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

# The clone, the releases and the running code belong to root; the bot's user
# can read them, not change them, so a fault in the bot cannot rewrite what
# root later runs. The build alone runs as the bot's user, in a folder of its
# own that root takes over when it is done.
fetch_code() { # -> prints the newest commit of $BRANCH
  local log=$STATE/git.log
  if [ ! -d "$APP/repo/.git" ]; then
    git clone -q --filter=blob:none --sparse --branch "$BRANCH" "$REPO" "$APP/repo" >"$log" 2>&1 || { cat "$log" >&2; return 1; }
    git -C "$APP/repo" sparse-checkout set trading-web >>"$log" 2>&1 || { cat "$log" >&2; return 1; }
  fi
  chown -R root:root "$APP/repo"
  git -C "$APP/repo" remote set-url origin "$REPO"
  git -C "$APP/repo" fetch -q origin "$BRANCH" >"$log" 2>&1 || { cat "$log" >&2; return 1; }
  git -C "$APP/repo" rev-parse FETCH_HEAD
}

own_code() { # the code folders: root's, read-only for the bot
  chown root:root "$APP" "$APP/releases"
  chmod 755 "$APP" "$APP/releases"
  [ -d "$APP/repo" ] && chown -R root:root "$APP/repo"
  local d
  for d in "$APP"/releases/*; do
    [ -d "$d" ] || continue
    chown -R root:root "$d"
    chmod -R go-w "$d"
    cache_link "$d"
  done
}

cache_link() { # release: its .next/cache in the bot's own folder (Next writes there)
  local rel=$1
  [ -d "$rel/.next" ] || return 0
  mkdir -p "$STATE/next-cache"
  chown "$SVC_USER:$SVC_USER" "$STATE/next-cache"
  if [ ! -L "$rel/.next/cache" ]; then
    rm -rf "$rel/.next/cache"
    ln -s "$STATE/next-cache" "$rel/.next/cache"
  fi
}

current_sha() { cat "$APP/current/.apex-sha" 2>/dev/null || true; }

build() { # sha -> the release folder, built
  local sha=$1 rel mem heap
  rel=$APP/releases/${sha:0:12}
  if [ -f "$rel/.next/BUILD_ID" ] && [ "$(cat "$rel/.apex-sha" 2>/dev/null)" = "$sha" ]; then
    echo "$rel"; return 0
  fi
  local work=$APP/build-${sha:0:12}
  rm -rf "$rel" "$work"
  git -C "$APP/repo" checkout -q --force --detach "$sha" >"$STATE/git.log" 2>&1 || { cat "$STATE/git.log" >&2; return 1; }
  mkdir -p "$work"
  cp -a "$APP/repo/trading-web/." "$work/"
  chown -R "$SVC_USER:$SVC_USER" "$work"
  mem=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
  heap=$(( mem < 3000 ? 1536 : 3072 ))
  say "Building ${sha:0:12} (a few minutes)" >&2
  if ! as_bot bash -c "cd '$work' && npm ci --no-audit --no-fund --loglevel=error && NODE_OPTIONS=--max-old-space-size=$heap npx --no-install next build" > "$STATE/build-${sha:0:12}.log" 2>&1; then
    warn "The build of ${sha:0:12} failed: tail -50 $STATE/build-${sha:0:12}.log" >&2
    tail -20 "$STATE/build-${sha:0:12}.log" >&2 || true
    rm -rf "$work"
    return 1
  fi
  echo "$sha" > "$work/.apex-sha"
  mv "$work" "$rel"
  chown -R root:root "$rel"
  chmod -R go-w "$rel"
  cache_link "$rel"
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

between_runs() { # waits until the minute's run is over (at most 60 s): the bot ends one before it stops, and meanwhile the site would be away
  local _
  for _ in $(seq 1 60); do
    [ "$(systemctl show -p ActiveState --value apexforex-tick.service 2>/dev/null)" = activating ] || return 0
    sleep 1
  done
}

point() { # name target: an atomic symlink switch
  ln -sfn "$2" "$APP/.$1.tmp"
  mv -Tf "$APP/.$1.tmp" "$APP/$1"
}

switch_to() { # release folder -> 0 when it runs; otherwise back to the old one
  local rel=$1 old=""
  [ -L "$APP/current" ] && old=$(readlink -f "$APP/current")
  between_runs
  point current "$rel"
  systemctl restart apexforex-bot
  if healthy; then
    if [ -n "$old" ] && [ "$old" != "$(readlink -f "$rel")" ]; then point previous "$old"; fi
    # A newer apexforex command is not put in by itself (it runs as root):
    # 'sudo apexforex self-update' does it, from root's own copy of the code.
    if [ -f "$APP/repo/trading-web/deploy/vps/install.sh" ] && ! cmp -s "$APP/repo/trading-web/deploy/vps/install.sh" "$SELF"; then
      date -u +%FT%TZ > "$CONF_DIR/self-update-available"
      echo "A newer apexforex command came with this version: sudo apexforex self-update"
    else
      rm -f "$CONF_DIR/self-update-available"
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
  find "$APP" -maxdepth 1 -name 'build-*' -type d -mmin +120 -exec rm -rf {} + 2>/dev/null || true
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
  between_runs
  point current "$prev"
  point previous "$cur"
  systemctl restart apexforex-bot
  healthy && say "Back to $(cat "$prev/.apex-sha" | cut -c1-12)." || warn "It does not start: journalctl -u apexforex-bot"
  # Do not update straight back to the version that was left.
  touch "$STATE/failed-$(cat "$cur/.apex-sha" 2>/dev/null)"
}

cmd_tick() { # one run of the bot (the timer's job)
  local out code left=40
  # While a new version starts, nothing listens for a moment (curl's 7: not
  # connected, so nothing was asked): the minute's run then waits for it.
  until out=$(curl -sS -m 170 -H @"$TICK_HEADER" -w '\n%{http_code}' "http://127.0.0.1:$PORT$BASE/api/tick" 2>&1); do
    code=$?
    if [ "$code" != 7 ] || [ "$left" = 0 ]; then echo "tick: no answer from the bot (curl: $code)"; return 1; fi
    left=$((left - 1))
    sleep 1
  done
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
  echo "Auto-update: $(systemctl is-active apexforex-update.timer)$([ -f "$CONF_DIR/self-update-available" ] && echo " (a newer apexforex command waits: sudo apexforex self-update)")"
  echo "Web ports:   $([ -f "$CONF_DIR/locked" ] && echo "Cloudflare only" || echo "open to everyone")"
  echo "Database:    $([ -n "$(env_get DATABASE_URL 2>/dev/null || true)" ] && echo "PostgreSQL on this server (sudo apexforex db status)" || echo "Supabase")"
  echo "Sign-in bot-check (Turnstile): $([ -n "$(env_get TURNSTILE_SECRET 2>/dev/null || true)" ] && echo on || echo off)"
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

cmd_turnstile() { # turn the sign-in bot-check (Cloudflare Turnstile) on: the server then verifies it
  need_root
  [ -s "$ENV_FILE" ] || die "Install the bot first."
  [ -t 0 ] || [ -r /dev/tty ] || die "Run it in a terminal: the secret is typed in (sudo apexforex turnstile)."
  local secret hostnames
  say "Cloudflare Turnstile secret for the sign-in widget."
  echo "   Get it in the Cloudflare dashboard: Turnstile -> the widget -> Settings -> Secret Key." >/dev/tty
  ask secret "Turnstile secret key (starts with 0x; typing hidden)" "" hidden
  [ -n "$secret" ] || die "No secret given; nothing changed. (To turn it off: sudo apexforex turnstile-off)"
  ask hostnames "Hostnames the sign-in is served on, comma-separated" "trading.apexacademypk.com"
  # Keep only the host part if a full URL was pasted (https://host/path -> host).
  hostnames=$(printf '%s' "$hostnames" | sed -E 's#https?://##g; s#/[^,]*##g; s/[[:space:]]//g')
  env_drop TURNSTILE_SECRET; env_drop TURNSTILE_HOSTNAMES
  { env_line TURNSTILE_SECRET "$secret"; env_line TURNSTILE_HOSTNAMES "$hostnames"; } >> "$ENV_FILE"
  chown root:"$SVC_USER" "$ENV_FILE"; chmod 640 "$ENV_FILE"
  systemctl restart apexforex-bot
  healthy && say "Turnstile is on: the sign-in checks the bot challenge before the password." || warn "The bot did not restart: journalctl -u apexforex-bot"
}

cmd_turnstile_off() { # stop verifying Turnstile (the widget still shows, the server stops checking it)
  need_root
  env_drop TURNSTILE_SECRET; env_drop TURNSTILE_HOSTNAMES
  chown root:"$SVC_USER" "$ENV_FILE"; chmod 640 "$ENV_FILE"
  systemctl restart apexforex-bot
  say "Turnstile checking is off."
}

cmd_refresh() { # the services, the code folders' owner and the session secret, as this version wants them
  need_root
  write_units
  own_code
  if ensure_session_secret; then
    chown root:"$SVC_USER" "$ENV_FILE"; chmod 640 "$ENV_FILE"
    systemctl restart apexforex-bot 2>/dev/null || true
    echo "A session secret was made: everybody signs in again (now with two-step sign-in)."
  fi
}

cmd_self_update() { # the apexforex command from root's copy of the running version
  need_root
  local sha src tmp
  sha=$(current_sha)
  [ -n "$sha" ] && [ -d "$APP/repo/.git" ] || die "No running version to take the command from."
  tmp=$(mktemp)
  git -C "$APP/repo" show "$sha:trading-web/deploy/vps/install.sh" > "$tmp" 2>/dev/null || { rm -f "$tmp"; die "The running version has no install.sh."; }
  src=$tmp
  bash -n "$src" || { rm -f "$tmp"; die "That script does not parse; nothing changed."; }
  if cmp -s "$src" "$SELF"; then rm -f "$tmp" "$CONF_DIR/self-update-available"; say "The apexforex command is up to date (${sha:0:12})."; return 0; fi
  say "Changes in the apexforex command (version ${sha:0:12}):"
  diff -u "$SELF" "$src" | grep -E '^[-+][^-+]' | head -40 || true
  install -m 755 "$src" "$SELF"
  rm -f "$tmp" "$CONF_DIR/self-update-available"
  "$SELF" refresh
  say "The apexforex command is updated."
}

cmd_mfa_reset() { # WHO: the second sign-in step of an account, or of the admin ('admin'), set up again at the next sign-in
  need_root
  local who=${1:-}
  [ -n "$who" ] || die "Usage: sudo apexforex mfa-reset <username|admin>"
  [ -n "$(env_get DATABASE_URL || true)" ] || die "This works with the database on this server (sudo apexforex db move)."
  case $who in *[!a-z0-9_-]*) die "Not a username." ;; esac
  if [ "$who" = admin ]; then
    runuser -u postgres -- psql -X -q -v ON_ERROR_STOP=1 -d "$PG_DB" -c "delete from kv where username = '' and (key in ('auth:admin-mfa', 'auth:admin-mfa-pending') or key like 'auth:admin:%')"
    say "The admin's two-step sign-in is reset; the admin sets it up again at the next sign-in."
  else
    runuser -u postgres -- psql -X -q -v ON_ERROR_STOP=1 -d "$PG_DB" -c "delete from kv where username = '$who' and (key in ('auth:mfa', 'auth:mfa-pending') or key like 'auth:session:%')"
    say "Two-step sign-in of $who is reset and $who is signed out everywhere."
  fi
}

# ---- the database on this server (apexforex db ...) ---------------------------------
# PostgreSQL listens on its Unix socket only (no network port); the bot is the
# role 'apexbot', known by its system user (peer authentication, no password)
# and allowed rows only; the tables belong to 'apexforex_owner', which cannot
# log in. Encrypted backups (age) every 6 hours, kept 14 days.
PG_DB=apexforex
PG_SOCKET=/var/run/postgresql
APP_DATABASE_URL="postgresql://apexbot@localhost/$PG_DB?host=$PG_SOCKET"
BACKUP_DIR=/var/backups/apexforex
BACKUP_PUB=$CONF_DIR/backup.pub
BACKUP_KEY=/root/apexforex-backup-key.txt

env_get() { # NAME: its value in the secrets file (unquoted, unescaped)
  local line v
  line=$(grep -m1 "^$1=" "$ENV_FILE" 2>/dev/null) || return 1
  v=${line#*=}; v=${v#\"}; v=${v%\"}
  v=${v//\\\\/$'\x01'}; v=${v//\\\"/\"}; v=${v//\\\$/\$}; v=${v//\\\`/\`}; v=${v//$'\x01'/\\}
  printf '%s' "$v"
}

env_drop() { # NAME: removes it from the secrets file
  sed -i "/^$1=/d" "$ENV_FILE"
}

psql_su() { runuser -u postgres -- psql -X -q -v ON_ERROR_STOP=1 "$@"; }

pg_version() { find /usr/lib/postgresql -maxdepth 1 -mindepth 1 -printf '%f\n' 2>/dev/null | sort -V | tail -1; }

db_install() {
  local need=""
  command -v pg_ctlcluster >/dev/null || need="postgresql"
  command -v age >/dev/null || need="$need age"
  if [ -n "$need" ]; then
    say "Installing:$need"
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -q >/dev/null
    # shellcheck disable=SC2086
    apt-get install -y -q $need >/dev/null
  fi
}

db_cluster() { # the 'main' cluster, with data checksums, socket only
  local ver conf
  ver=$(pg_version)
  [ -n "$ver" ] || die "PostgreSQL is not installed."
  # The cluster the package made has no data checksums; while it holds no
  # data of ours it is made again with them (damaged pages are then found).
  if [ -n "$(pg_lsclusters -h 2>/dev/null | awk -v v="$ver" '$1 == v && $2 == "main"')" ]; then
    pg_ctlcluster "$ver" main start 2>/dev/null || true
    local _w
    for _w in $(seq 1 30); do runuser -u postgres -- psql -X -Atc 'select 1' >/dev/null 2>&1 && break; sleep 1; done
    if [ "$(runuser -u postgres -- psql -X -Atc "select count(*) from pg_database where datname not in ('postgres', 'template0', 'template1')" 2>/dev/null)" = "0" ] \
       && [ "$(runuser -u postgres -- psql -X -Atc 'show data_checksums' 2>/dev/null)" = "off" ]; then
      say "Making the database cluster again, with data checksums"
      pg_dropcluster --stop "$ver" main
      pg_createcluster "$ver" main --locale=C.UTF-8 --encoding=UTF8 -- --data-checksums >/dev/null
    fi
  else
    pg_createcluster "$ver" main --locale=C.UTF-8 --encoding=UTF8 -- --data-checksums >/dev/null
  fi
  conf=/etc/postgresql/$ver/main
  mkdir -p "$conf/conf.d"
  grep -q "^include_dir = 'conf.d'" "$conf/postgresql.conf" || echo "include_dir = 'conf.d'" >> "$conf/postgresql.conf"
  cat > "$conf/conf.d/90-apexforex.conf" <<CONF
# Apex Forex Trading (written by apexforex): no network port at all; the
# Unix socket only. Connections and slow statements go to the log.
listen_addresses = ''
unix_socket_permissions = 0777
password_encryption = 'scram-sha-256'
log_connections = on
log_disconnections = on
log_line_prefix = '%m [%p] %q%u@%d '
log_min_duration_statement = 2000
idle_in_transaction_session_timeout = '5min'
CONF
  # Who may connect: the superuser and the bot, each as its own system user;
  # everyone and everything else is refused. The academy site on the same
  # server (apexacademy) has one line of its own here, for its own database
  # only: it is kept when this file is written again.
  local academy=""
  [ -f "$conf/pg_hba.conf" ] && academy=$(grep -E '^local[[:space:]]+apexacademy[[:space:]]+apexacademy[[:space:]]+peer[[:space:]]*$' "$conf/pg_hba.conf" | head -1 || true)
  cat > "$conf/pg_hba.conf" <<HBA
# Apex Forex Trading (written by apexforex)
# TYPE  DATABASE    USER       ADDRESS   METHOD
local   all         postgres             peer
local   $PG_DB      apexbot              peer
${academy:-# (no other site on this server)}
local   all         all                  reject
host    all         all        all       reject
hostssl all         all        all       reject
HBA
  chown postgres:postgres "$conf/pg_hba.conf" "$conf/conf.d/90-apexforex.conf"
  chmod 640 "$conf/pg_hba.conf"
  systemctl enable postgresql >/dev/null 2>&1 || true
  systemctl restart "postgresql@$ver-main"
  local _
  for _ in $(seq 1 30); do runuser -u postgres -- psql -X -Atc 'select 1' >/dev/null 2>&1 && break; sleep 1; done
}

db_roles_schema() { # roles, the database, the tables (deploy/vps/schema.sql)
  local schema=$APP/current/deploy/vps/schema.sql
  [ -f "$schema" ] || die "The running version has no deploy/vps/schema.sql yet: run 'sudo apexforex update --force' first."
  psql_su <<SQL
do \$\$ begin
  if not exists (select 1 from pg_roles where rolname = 'apexforex_owner') then create role apexforex_owner nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'apexbot') then create role apexbot login; end if;
end \$\$;
alter role apexbot nosuperuser nocreatedb nocreaterole noreplication nobypassrls login connection limit 20;
alter role apexbot set statement_timeout = '30s';
alter role apexbot set idle_in_transaction_session_timeout = '60s';
revoke connect on database postgres from public;
revoke connect on database template1 from public;
SQL
  if [ "$(runuser -u postgres -- psql -X -Atc "select 1 from pg_database where datname = '$PG_DB'")" != "1" ]; then
    runuser -u postgres -- createdb -O apexforex_owner -T template0 -E UTF8 --locale=C.UTF-8 "$PG_DB"
  fi
  psql_su <<SQL
revoke all on database $PG_DB from public;
grant connect, temporary on database $PG_DB to apexbot;
SQL
  psql_su -d "$PG_DB" -f "$schema"
}

db_backup_setup() {
  mkdir -p "$BACKUP_DIR"
  chmod 700 "$BACKUP_DIR"
  if [ ! -s "$BACKUP_PUB" ]; then
    if [ ! -s "$BACKUP_KEY" ]; then
      (umask 077; age-keygen -o "$BACKUP_KEY" 2>/dev/null)
    fi
    age-keygen -y "$BACKUP_KEY" > "$BACKUP_PUB"
    chmod 644 "$BACKUP_PUB"
  fi
  cat > /etc/systemd/system/apexforex-backup.service <<UNIT
[Unit]
Description=Apex Forex Trading: encrypted backup of the database
After=postgresql.service

[Service]
Type=oneshot
ExecStart=$SELF db backup --quiet
Nice=10
UNIT
  cat > /etc/systemd/system/apexforex-backup.timer <<UNIT
[Unit]
Description=Apex Forex Trading: back up the database every 6 hours

[Timer]
OnCalendar=*-*-* 00/6:17:00
Persistent=true
RandomizedDelaySec=5min

[Install]
WantedBy=timers.target
UNIT
  systemctl daemon-reload
  systemctl enable --now apexforex-backup.timer >/dev/null 2>&1 || true
}

cmd_db_backup() { # one encrypted backup now; old ones go after 14 days (the newest 3 stay)
  need_root
  local quiet=0 file
  [ "${1:-}" = --quiet ] && quiet=1
  [ -s "$BACKUP_PUB" ] || die "No backup key yet: run 'sudo apexforex db setup'."
  mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
  file=$BACKUP_DIR/apexforex-$(date -u +%Y%m%dT%H%M%SZ).dump.age
  if ! (set -o pipefail; runuser -u postgres -- pg_dump -Fc -d "$PG_DB" | age -R "$BACKUP_PUB" -o "$file.part"); then
    rm -f "$file.part"
    die "The backup failed."
  fi
  chmod 600 "$file.part"
  mv -f "$file.part" "$file"
  find "$BACKUP_DIR" -maxdepth 1 -name 'apexforex-*.dump.age' -mtime +14 -printf '%T@ %p\n' | sort -n | head -n -3 | cut -d' ' -f2- | xargs -r rm -f
  [ $quiet = 1 ] || say "Backup: $file ($(du -h "$file" | cut -f1), encrypted)"
}

cmd_db_restore() { # FILE: back to that backup (the newest when none is named)
  need_root
  local file=${1:-} safety
  [ -n "$file" ] || file=$(find "$BACKUP_DIR" -maxdepth 1 -name 'apexforex-*.dump.age' -printf '%T@ %p\n' | sort -n | tail -1 | cut -d' ' -f2-)
  [ -f "$file" ] || die "No backup to restore (sudo ls $BACKUP_DIR)."
  [ -s "$BACKUP_KEY" ] || die "The backup key ($BACKUP_KEY) is not on this server: put it back there first."
  age -d -i "$BACKUP_KEY" "$file" > /dev/null || die "That file cannot be read with the backup key."
  say "Restoring $file"
  cmd_db_backup --quiet && safety=$(find "$BACKUP_DIR" -maxdepth 1 -name 'apexforex-*.dump.age' -printf '%T@ %p\n' | sort -n | tail -1 | cut -d' ' -f2-)
  systemctl stop apexforex-tick.timer apexforex-bot
  if (set -o pipefail; age -d -i "$BACKUP_KEY" "$file" | runuser -u postgres -- pg_restore --clean --if-exists --single-transaction --exit-on-error -d "$PG_DB"); then
    say "Restored. (The state just before is saved as ${safety:-a backup}.)"
  else
    warn "The restore failed and was rolled back: the database is as it was."
  fi
  systemctl start apexforex-bot
  healthy || warn "The bot does not start: journalctl -u apexforex-bot"
  systemctl start apexforex-tick.timer
}

cmd_db_setup() { # PostgreSQL on this server, locked down, with backups (the bot keeps using Supabase until 'db move')
  need_root
  db_install
  db_cluster
  db_roles_schema
  db_backup_setup
  say "The database on this server is ready (no network port; the bot's role may touch rows only)."
  echo "   Backups: every 6 hours, encrypted, in $BACKUP_DIR"
  echo "   Their key: $BACKUP_KEY. Keep a copy of it somewhere safe (a password manager):"
  echo "   without it a backup cannot be read. Show it once with: sudo cat $BACKUP_KEY"
}

wait_for_release() { # the running version has the PostgreSQL code (an update first when it has not)
  exec 8>"$LOCK"
  flock -w 1200 8 || die "An update has been running for 20 minutes: try again later."
  flock -u 8
  if [ ! -f "$APP/current/lib/pgstore.ts" ] || [ ! -f "$APP/current/scripts/migrate-to-postgres.mjs" ]; then
    say "Updating the bot first (the database code is in the newest version)"
    cmd_update --force || die "The update failed."
  fi
}

cmd_db_move() { # copies the data from Supabase and switches the bot to this server's database
  need_root
  local url key started ok=0 out
  url=$(env_get SUPABASE_URL || true)
  key=$(env_get SUPABASE_SECRET_KEY || env_get SUPABASE_SERVICE_ROLE_KEY || true)
  if [ -n "$(env_get DATABASE_URL || true)" ]; then
    say "The bot already uses this server's database."; return 0
  fi
  [ -n "$url" ] && [ -n "$key" ] || die "No Supabase address and key in $ENV_FILE to copy from."
  wait_for_release
  cmd_db_setup
  say "Moving the data. The bot pauses for about a minute (open trades are kept)."
  started=$(date +%s%3N)
  systemctl stop apexforex-tick.timer apexforex-bot
  # The copy, as the database superuser over the socket; the Supabase key is
  # passed in the environment (not on a command line).
  if out=$(cd "$APP/current" && SUPABASE_URL=$url SUPABASE_SECRET_KEY=$key \
      DATABASE_URL="postgresql://postgres@localhost/$PG_DB?host=$PG_SOCKET" \
      runuser -u postgres -- node scripts/migrate-to-postgres.mjs 2>&1); then
    echo "$out" | sed 's/^/   /'
    env_drop DATABASE_URL
    env_line DATABASE_URL "$APP_DATABASE_URL" >> "$ENV_FILE"
    systemctl start apexforex-bot
    if healthy && runuser -u "$SVC_USER" -- "$SELF" tick >/dev/null 2>&1 \
       && [ "$(runuser -u postgres -- psql -X -d "$PG_DB" -Atc "select (value->>'last')::bigint >= $started from kv where username = '' and key = 'bot:timer'")" = "t" ]; then
      ok=1
    fi
  else
    echo "$out" | sed 's/^/   /' >&2
  fi
  if [ $ok = 1 ]; then
    systemctl start apexforex-tick.timer
    cmd_db_backup --quiet || warn "The first backup failed: sudo apexforex db backup"
    say "Done: the bot uses the database on this server now."
    echo "   Supabase is not changed (it keeps the data as it was a minute ago)."
    echo "   Back to Supabase if ever needed: sudo apexforex db back-to-supabase"
  else
    warn "The move did not finish; the bot goes back to Supabase."
    env_drop DATABASE_URL
    systemctl restart apexforex-bot
    healthy || warn "The bot does not start: journalctl -u apexforex-bot"
    systemctl start apexforex-tick.timer
    return 1
  fi
}

cmd_db_back() { # the bot back on Supabase (what changed here since the move is not copied back)
  need_root
  env_drop DATABASE_URL
  systemctl restart apexforex-bot
  healthy && say "The bot uses Supabase again." || warn "It does not start: journalctl -u apexforex-bot"
}

cmd_db_status() {
  local ver latest
  ver=$(pg_version)
  echo "Bot uses:      $([ -n "$(env_get DATABASE_URL || true)" ] && echo "PostgreSQL on this server" || echo "Supabase")"
  echo "PostgreSQL:    ${ver:-not installed} $(systemctl is-active "postgresql@$ver-main" 2>/dev/null || true)"
  if [ -n "$ver" ] && runuser -u postgres -- psql -X -Atc 'select 1' >/dev/null 2>&1; then
    echo "Network port:  $([ -z "$(runuser -u postgres -- psql -X -Atc 'show listen_addresses')" ] && echo "none (socket only)" || echo "OPEN: $(runuser -u postgres -- psql -X -Atc 'show listen_addresses')")"
    echo "Checksums:     $(runuser -u postgres -- psql -X -Atc 'show data_checksums')"
    echo "Size:          $(runuser -u postgres -- psql -X -Atc "select pg_size_pretty(pg_database_size('$PG_DB'))" 2>/dev/null || echo -)"
    runuser -u postgres -- psql -X -d "$PG_DB" -Atc "select 'Rows:          accounts ' || (select count(*) from app_users) || ', values ' || (select count(*) from kv) || ', log ' || (select count(*) from activity) || ', equity ' || (select count(*) from equity)" 2>/dev/null || true
  fi
  latest=$(find "$BACKUP_DIR" -maxdepth 1 -name 'apexforex-*.dump.age' -printf '%T@ %p\n' 2>/dev/null | sort -n | tail -1 | cut -d' ' -f2-)
  echo "Last backup:   ${latest:-none} $([ -n "$latest" ] && date -u -r "$latest" '+(%Y-%m-%d %H:%M UTC)')"
  echo "Backups kept:  $(find "$BACKUP_DIR" -maxdepth 1 -name 'apexforex-*.dump.age' 2>/dev/null | wc -l), next: $(systemctl show apexforex-backup.timer -p NextElapseUSecRealtime --value 2>/dev/null || echo -)"
}

cmd_db() {
  case "${1:-status}" in
    setup)   cmd_db_setup ;;
    move)    cmd_db_move ;;
    back-to-supabase) cmd_db_back ;;
    backup)  shift; cmd_db_backup "$@" ;;
    restore) shift; cmd_db_restore "$@" ;;
    status)  cmd_db_status ;;
    *) echo "Usage: apexforex db [status|setup|move|backup|restore [file]|back-to-supabase]"; exit 2 ;;
  esac
}

# Build a simulated backtest history for an account. It replays real past
# prices through the same strategy and paper account the live bot uses and
# records the trades it would have made; it never trades live and writes only
# the account you name. A dry run (no --commit) only prints the summary.
#   apexforex backtest --user fahadd --copy-from fahad --days 365            (preview)
#   apexforex backtest --user fahadd --copy-from fahad --days 365 --commit   (save it)
cmd_backtest() {
  need_root
  local db oanda tsx="$APP/current/node_modules/.bin/tsx"
  [ -f "$APP/current/scripts/backtest.ts" ] || die "This bot version has no backtest script. Update first: sudo apexforex update."
  [ -x "$tsx" ] || die "The build tool (tsx) is missing from the current release; run: sudo apexforex update."
  db=$(env_get DATABASE_URL || true)
  [ -n "$db" ] || die "The backtest needs this server's database (sudo apexforex db move)."
  oanda=$(env_get OANDA_TOKEN || true)
  [ -n "$oanda" ] || die "The backtest needs an OANDA token for the prices (sudo apexforex secrets)."
  cd "$APP/current" || die "The app folder is missing."
  runuser -u "$SVC_USER" -- env HOME="$STATE" NEXT_TELEMETRY_DISABLED=1 npm_config_update_notifier=false \
    DATABASE_URL="$db" OANDA_TOKEN="$oanda" SESSION_SECRET="$(env_get SESSION_SECRET || true)" \
    OANDA_ACCOUNT="$(env_get OANDA_ACCOUNT || true)" MARKET_SOURCE="$(env_get MARKET_SOURCE || true)" \
    "$tsx" scripts/backtest.ts "$@"
}

# Take an entry the bot recorded as missed, afterwards: the trade the bot would
# have made, at the setup's own entry price and time, followed on the real
# one-minute prices from there (never a trade at the price now). It writes only
# the account you name. A dry run (no --commit) only prints what it would do.
#   apexforex take-missed --user 5waves --list                     (what is on record as missed)
#   apexforex take-missed --user 5waves --market XAUUSD            (preview)
#   apexforex take-missed --user 5waves --market XAUUSD --commit   (take it)
cmd_take_missed() {
  need_root
  local db oanda tsx="$APP/current/node_modules/.bin/tsx"
  [ -f "$APP/current/scripts/take-missed.ts" ] || die "This bot version has no take-missed script. Update first: sudo apexforex update."
  [ -x "$tsx" ] || die "The build tool (tsx) is missing from the current release; run: sudo apexforex update."
  db=$(env_get DATABASE_URL || true)
  [ -n "$db" ] || die "It needs this server's database (sudo apexforex db move)."
  oanda=$(env_get OANDA_TOKEN || true)
  [ -n "$oanda" ] || die "It needs an OANDA token for the prices (sudo apexforex secrets)."
  cd "$APP/current" || die "The app folder is missing."
  runuser -u "$SVC_USER" -- env HOME="$STATE" NEXT_TELEMETRY_DISABLED=1 npm_config_update_notifier=false \
    DATABASE_URL="$db" OANDA_TOKEN="$oanda" SESSION_SECRET="$(env_get SESSION_SECRET || true)" \
    OANDA_ACCOUNT="$(env_get OANDA_ACCOUNT || true)" MARKET_SOURCE="$(env_get MARKET_SOURCE || true)" \
    "$tsx" scripts/take-missed.ts "$@"
}

# Manage bot accounts.
#   apexforex account list                     — every account and why it is/isn't trading
#   apexforex account run <all|user1,user2,…>  — which accounts the scheduler trades (BOT_ACCOUNTS)
#   apexforex account new --user account120 --copy-from fahad --timeframes 5m \
#       --balance 200 --risk 5 --max-open 4    — create one configured like another
account_db() { # -> prints DATABASE_URL or dies
  [ -f "$APP/current/scripts/new-account.ts" ] || die "This bot version is too old for account commands. Update first: sudo apexforex update."
  [ -x "$APP/current/node_modules/.bin/tsx" ] || die "The build tool (tsx) is missing from the current release; run: sudo apexforex update."
  local db; db=$(env_get DATABASE_URL || true)
  [ -n "$db" ] || die "This needs the database on this server (sudo apexforex db move)."
  printf '%s' "$db"
}
cmd_account() {
  need_root
  local sub="${1:-list}"; shift || true
  local tsx="$APP/current/node_modules/.bin/tsx" db
  case "$sub" in
    # Both scripts read the settings as the bot does, so they get the bot's own
    # price service (OANDA_TOKEN and its two companions) as the backtest does.
    # Without the token they saw no OANDA: `list` reported every account as
    # "source: kraken" with Kraken's default markets, and `new` stored the copy
    # that way, whatever the running bot really uses.
    new)
      db=$(account_db)
      cd "$APP/current" || die "The app folder is missing."
      runuser -u "$SVC_USER" -- env HOME="$STATE" NEXT_TELEMETRY_DISABLED=1 npm_config_update_notifier=false \
        DATABASE_URL="$db" OANDA_TOKEN="$(env_get OANDA_TOKEN || true)" \
        OANDA_ACCOUNT="$(env_get OANDA_ACCOUNT || true)" MARKET_SOURCE="$(env_get MARKET_SOURCE || true)" \
        "$tsx" scripts/new-account.ts "$@"
      ;;
    list|status|"")
      db=$(account_db)
      [ -f "$APP/current/scripts/accounts-status.ts" ] || die "This bot version has no account-status script. Update first: sudo apexforex update."
      cd "$APP/current" || die "The app folder is missing."
      runuser -u "$SVC_USER" -- env HOME="$STATE" NEXT_TELEMETRY_DISABLED=1 npm_config_update_notifier=false \
        DATABASE_URL="$db" BOT_ACCOUNTS="$(env_get BOT_ACCOUNTS || true)" OANDA_TOKEN="$(env_get OANDA_TOKEN || true)" \
        OANDA_ACCOUNT="$(env_get OANDA_ACCOUNT || true)" MARKET_SOURCE="$(env_get MARKET_SOURCE || true)" \
        "$tsx" scripts/accounts-status.ts
      ;;
    run)
      local arg="${1:-}"
      [ -n "$arg" ] || { echo "Usage: apexforex account run <all|user1,user2,…>   (which accounts the scheduler trades)"; exit 2; }
      env_drop BOT_ACCOUNTS
      if [ "$arg" = all ]; then
        say "The scheduler will trade every account."
      else
        env_line BOT_ACCOUNTS "$arg" >> "$ENV_FILE"
        say "The scheduler will trade only: $arg"
      fi
      systemctl restart apexforex-bot
      healthy && say "The bot restarted." || warn "It does not start: journalctl -u apexforex-bot"
      ;;
    *) echo "Usage: apexforex account [list|run <all|user1,user2,…>|new --user <name> [--copy-from <name>] [--timeframes 5m] [--balance N] [--risk N] [--max-open N] [--password ...]]"; exit 2 ;;
  esac
}

# ---- the server itself (apexforex harden) --------------------------------------------
cmd_harden() { # security updates, fail2ban, kernel network settings; SSH by key only with --ssh-keys-only
  need_root
  local keys_only=0 a
  for a in "$@"; do [ "$a" = --ssh-keys-only ] && keys_only=1; done
  export DEBIAN_FRONTEND=noninteractive
  local need="" pkg
  for pkg in unattended-upgrades fail2ban python3-systemd; do dpkg -s "$pkg" >/dev/null 2>&1 || need="$need $pkg"; done
  if [ -n "$need" ]; then
    apt-get update -q >/dev/null
    # shellcheck disable=SC2086
    apt-get install -y -q $need >/dev/null
  fi
  cat > /etc/apt/apt.conf.d/20auto-upgrades <<CONF
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
CONF
  say "Security updates: installed automatically every day"

  cat > /etc/fail2ban/jail.d/apexforex.conf <<CONF
# Apex Forex Trading (written by apexforex)
[sshd]
enabled  = true
backend  = systemd
maxretry = 5
findtime = 10m
bantime  = 1h

[recidive]
enabled  = true
bantime  = 1w
findtime = 1d
CONF
  systemctl enable --now fail2ban >/dev/null 2>&1 || true
  systemctl restart fail2ban
  say "fail2ban: 5 wrong SSH logins in 10 minutes = banned 1 hour; repeat offenders 1 week"

  cat > /etc/sysctl.d/90-apexforex.conf <<CONF
# Apex Forex Trading (written by apexforex)
net.ipv4.tcp_syncookies = 1
net.ipv4.conf.all.rp_filter = 2
net.ipv4.conf.default.rp_filter = 2
net.ipv4.conf.all.accept_redirects = 0
net.ipv4.conf.default.accept_redirects = 0
net.ipv6.conf.all.accept_redirects = 0
net.ipv6.conf.default.accept_redirects = 0
net.ipv4.conf.all.send_redirects = 0
net.ipv4.conf.all.accept_source_route = 0
net.ipv6.conf.all.accept_source_route = 0
net.ipv4.icmp_echo_ignore_broadcasts = 1
kernel.kptr_restrict = 2
kernel.dmesg_restrict = 1
fs.protected_hardlinks = 1
fs.protected_symlinks = 1
CONF
  sysctl --system >/dev/null 2>&1 || true
  say "Kernel network settings: hardened"

  if [ $keys_only = 1 ]; then
    if ! grep -qsE '^(ssh-(ed25519|rsa)|ecdsa-sha2-|sk-)' /root/.ssh/authorized_keys; then
      warn "No SSH key in /root/.ssh/authorized_keys: password login stays on (add your key first)."
    else
      cat > /etc/ssh/sshd_config.d/00-apexforex.conf <<CONF
# Apex Forex Trading (written by apexforex): keys only
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
PubkeyAuthentication yes
MaxAuthTries 3
LoginGraceTime 30
X11Forwarding no
CONF
      if sshd -t 2>/dev/null; then
        systemctl reload ssh 2>/dev/null || systemctl reload sshd
        say "SSH: keys only (no passwords). Keep this window open and try a new login in a second window."
        echo "   If the new login fails: sudo rm /etc/ssh/sshd_config.d/00-apexforex.conf && sudo systemctl reload ssh"
      else
        rm -f /etc/ssh/sshd_config.d/00-apexforex.conf
        warn "sshd did not accept the settings; SSH is unchanged."
      fi
    fi
  else
    echo "   SSH: unchanged (passwords allowed, fail2ban on). For keys only, add your key, then: sudo apexforex harden --ssh-keys-only"
  fi
}

case "${1:-install}" in
  install)  shift || true; cmd_install "$@" ;;
  update)   shift; cmd_update "$@" ;;
  rollback) cmd_rollback ;;
  tick)     cmd_tick ;;
  status)   cmd_status ;;
  logs)     shift; cmd_logs "$@" ;;
  secrets)  cmd_secrets ;;
  refresh)  cmd_refresh ;;
  turnstile) cmd_turnstile ;;
  turnstile-off) cmd_turnstile_off ;;
  self-update) cmd_self_update ;;
  mfa-reset) shift; cmd_mfa_reset "$@" ;;
  lock)     shift; cmd_lock "$@" ;;
  unlock)   cmd_unlock ;;
  db)       shift; cmd_db "$@" ;;
  account)  shift; cmd_account "$@" ;;
  backtest) shift; cmd_backtest "$@" ;;
  take-missed) shift; cmd_take_missed "$@" ;;
  harden)   shift; cmd_harden "$@" ;;
  *) echo "Usage: apexforex [install|status|logs [lines]|update [--force]|rollback|secrets|turnstile|self-update|mfa-reset <user|admin>|lock|unlock|db ...|account [list|run <all|users>|new --user <name> [--copy-from <name>] [--timeframes 5m] [--balance N] [--risk N] [--max-open N]]|backtest --user <name> [--copy-from <name>] [--days N] [--commit]|take-missed --user <name> [--list | --market <symbol> [--interval 5m] [--setup <id>] [--commit]]|harden [--ssh-keys-only]]"; exit 2 ;;
esac
