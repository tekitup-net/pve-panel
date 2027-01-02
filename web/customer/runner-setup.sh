#!/bin/sh
# TekitUp: what the VM of a CI runner runs at its first start, as root, on Debian. See src/runners/runners.service.ts.
# cloud-init starts it (runner-vendor.yaml of provision-fr-mlh1):  curl -fsS6 $PANEL/runner-setup.sh | PANEL=$PANEL sh
# The panel knows this VM by its IPv6 address: so every request goes over IPv6 (-6).
set -u
PANEL=${PANEL:?the address of the panel}
export DEBIAN_FRONTEND=noninteractive

say() { curl -fsS6 -m 30 -H 'content-type: application/json' -d "$1" "$PANEL/api/runner/state" >/dev/null 2>&1 || true; }
# What the person reads in the panel: one line, without what would break the JSON.
failed() {
  say "{\"state\":\"failed\",\"error\":\"$(printf '%s' "$1" | tr -d '"\\' | tr -c '[:print:]' ' ' | cut -c1-250)\"}"
  exit 1
}
# The last line that a failed command wrote, for the person.
run() { "$@" >/tmp/runner-step.log 2>&1 || failed "$1 $2: $(tail -n 1 /tmp/runner-step.log)"; }

config=$(curl -fsS6 -m 30 --retry 10 --retry-delay 6 --retry-all-errors "$PANEL/api/runner/config") || exit 1 # nobody to tell
value() { printf '%s\n' "$config" | sed -n "s/^$1=//p" | head -n 1; }
FORGE=$(value FORGE); URL=$(value URL); TOKEN=$(value TOKEN); NAME=$(value NAME); UUID=$(value UUID); LABELS=$(value LABELS)
[ -n "$FORGE" ] && [ -n "$URL" ] && [ -n "$TOKEN" ] && [ -n "$NAME" ] || failed "the panel gave no complete answer"
# Said at once: a runner that registers waits for ever for a forge that does not answer (2027-01-02).
curl -sS -m 20 -o /dev/null "$URL" 2>/tmp/runner-step.log || failed "this runner cannot reach $URL: $(tail -n 1 /tmp/runner-step.log)"

run apt-get update
run apt-get install -y docker.io git curl ca-certificates tar xz-utils
# The jobs run as this user. With Docker it is root on this machine, which is theirs alone.
id runner >/dev/null 2>&1 || run useradd --create-home --shell /bin/bash runner
run usermod -aG docker runner
run systemctl enable --now docker
# The address of the last version: where "latest" sends, without the API of the forge, which counts the requests of an address.
latest() { curl -fsSL -m 30 -o /dev/null -w '%{url_effective}' "$1" | sed -n 's|.*/v\([0-9.]*\)$|\1|p'; }
unit() {
  cat >/etc/systemd/system/ci-runner.service <<UNIT
[Unit]
Description=TekitUp CI runner
After=docker.service network-online.target
Wants=network-online.target
[Service]
User=runner
WorkingDirectory=/home/runner
ExecStart=$1
Restart=always
RestartSec=10
[Install]
WantedBy=multi-user.target
UNIT
  run systemctl daemon-reload
  run systemctl enable --now ci-runner.service
}

case $FORGE in
  github)
    version=$(latest https://github.com/actions/runner/releases/latest)
    [ -n "$version" ] || failed "could not find the last version of the GitHub runner"
    run curl -fsSL -m 600 -o /tmp/runner.tar.gz "https://github.com/actions/runner/releases/download/v$version/actions-runner-linux-x64-$version.tar.gz"
    run install -d -o runner -g runner /home/runner/actions-runner
    run tar xzf /tmp/runner.tar.gz -C /home/runner/actions-runner
    run chown -R runner:runner /home/runner/actions-runner
    run /home/runner/actions-runner/bin/installdependencies.sh
    run su runner -c "cd /home/runner/actions-runner && ./config.sh --unattended --replace --url '$URL' --token '$TOKEN' --name '$NAME' --labels tekitup"
    # Its own script makes the service, and the runner keeps itself up to date.
    (cd /home/runner/actions-runner && run ./svc.sh install runner && run ./svc.sh start) || exit 1
    ;;
  gitlab)
    run curl -fsSL -m 600 -o /usr/local/bin/gitlab-runner https://s3.dualstack.us-east-1.amazonaws.com/gitlab-runner-downloads/latest/binaries/gitlab-runner-linux-amd64
    run chmod +x /usr/local/bin/gitlab-runner
    run gitlab-runner register --non-interactive --url "$URL" --token "$TOKEN" --executor docker --docker-image debian:stable-slim --docker-pull-policy if-not-present --description "$NAME"
    run gitlab-runner install --user=runner --working-directory=/home/runner
    run gitlab-runner start
    ;;
  forgejo)
    # Its page of the last version does not send to the version: its documentation gives this address.
    version=$(curl -fsSL -m 30 https://data.forgejo.org/api/v1/repos/forgejo/runner/releases/latest | sed -n 's/.*"tag_name" *: *"v\([0-9.]*\)".*/\1/p' | head -n 1)
    [ -n "$version" ] || failed "could not find the last version of the Forgejo runner"
    run curl -fsSL -m 600 -o /usr/local/bin/forgejo-runner "https://code.forgejo.org/forgejo/runner/releases/download/v$version/forgejo-runner-$version-linux-amd64"
    run chmod +x /usr/local/bin/forgejo-runner
    LABELS=${LABELS:-docker:docker://node:lts,ubuntu-latest:docker://node:lts}
    if [ -n "$UUID" ]; then
      # A recent Forgejo gives a UUID with the token: both go in the configuration, and nothing is registered.
      (umask 077
        { printf 'server:\n  connections:\n    forge:\n      url: "%s"\n      uuid: "%s"\n      token: "%s"\nrunner:\n  labels:\n' "$URL" "$UUID" "$TOKEN"
          printf '%s\n' "$LABELS" | tr ',' '\n' | sed 's/.*/    - "&"/'; } >/home/runner/config.yml)
      run chown runner:runner /home/runner/config.yml
      unit "/usr/local/bin/forgejo-runner daemon --config /home/runner/config.yml"
      # It leaves at once when the forge refuses it, and systemd starts it again after 10 s: its last word is the reason.
      sleep 20
      [ "$(systemctl show -p NRestarts --value ci-runner.service)" = 0 ] && systemctl is-active --quiet ci-runner.service \
        || failed "the forge refused this runner: $(journalctl -u ci-runner.service -o cat | grep '^Error: ' | tail -n 1)"
    else
      # An older Forgejo gives one token. "register" is deprecated, and still works for it.
      run timeout 120 su runner -c "cd /home/runner && forgejo-runner register --no-interactive --instance '$URL' --token '$TOKEN' --name '$NAME' --labels '$LABELS'"
      unit "/usr/local/bin/forgejo-runner daemon"
    fi
    ;;
  gitea)
    version=$(curl -fsSL -m 30 https://dl.gitea.com/gitea-runner/version.json 2>/dev/null | sed -n 's/.*"version" *: *"\([0-9.]*\)".*/\1/p' | head -n 1)
    [ -n "$version" ] || failed "could not find the last version of the Gitea runner"
    run curl -fsSL -m 600 -o /usr/local/bin/gitea-runner "https://dl.gitea.com/gitea-runner/$version/gitea-runner-$version-linux-amd64"
    run chmod +x /usr/local/bin/gitea-runner
    run timeout 120 su runner -c "cd /home/runner && gitea-runner register --no-interactive --instance '$URL' --token '$TOKEN' --name '$NAME' --labels '${LABELS:-ubuntu-latest:docker://docker.gitea.com/runner-images:ubuntu-latest}'"
    unit "/usr/local/bin/gitea-runner daemon"
    ;;
  *) failed "the forge $FORGE is unknown here" ;;
esac

say '{"state":"online"}'
