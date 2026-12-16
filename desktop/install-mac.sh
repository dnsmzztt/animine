#!/bin/sh
# Il processo principale prepara e verifica la nuova app prima di avviare questa copia.
set -eu
app=$1
stage=$2
parent=$3
next="$stage/AniMine.app"
backup="$stage/previous.app"
case "$parent" in ''|*[!0-9]*) exit 1 ;; esac
case "$stage" in "${app%/*}"/.animine-update-??????) ;; *) exit 1 ;; esac
[ -d "$app" ] && [ ! -L "$app" ] && [ -d "$next" ] && [ ! -L "$next" ] || exit 1
[ ! -e "$backup" ] && [ ! -L "$backup" ] || exit 1
for bundle in "$app" "$next"; do
  [ "$(/usr/bin/plutil -extract CFBundleIdentifier raw -o - "$bundle/Contents/Info.plist")" = it.animine.desktop ] || exit 1
done
version=$(/usr/bin/plutil -extract CFBundleShortVersionString raw -o - "$next/Contents/Info.plist")
: > "$stage/armed"
i=0
while kill -0 "$parent" 2>/dev/null; do
  [ "$i" -lt 600 ] || exit 1
  i=$((i + 1))
  /bin/sleep 0.1
done
[ -f "$stage/proceed" ] || exit 1

alert() {
  /usr/bin/osascript -e 'display alert "Aggiornamento di AniMine" message "Installazione non riuscita. La versione precedente è stata conservata." as warning' || true
}

# Su un unico volume le rinomine non copiano i file e consentono il ripristino.
if ! /bin/mv "$app" "$backup"; then
  /usr/bin/open "$app" || true
  alert
  exit 1
fi
if ! /bin/mv "$next" "$app" || ! /usr/bin/open -n "$app" --args "--animine-update=${stage##*/}"; then
  if [ -e "$app" ] && [ ! -e "$next" ]; then /bin/mv "$app" "$next"; fi
  if [ ! -e "$app" ]; then /bin/mv "$backup" "$app" && /usr/bin/open "$app" || true; fi
  alert
  exit 1
fi

# Se l'avvio non viene confermato, la copia precedente rimane disponibile per il recupero.
i=0
while [ ! -f "$stage/started" ]; do
  [ "$i" -lt 300 ] || exit 1
  i=$((i + 1))
  /bin/sleep 0.2
done
[ "$(/bin/cat "$stage/started")" = "$version" ] || exit 1
/bin/rm -rf "$backup"
/bin/rm -f "$stage/started" "$stage/proceed" "$stage/armed" "$stage/install-mac.sh"
/bin/rmdir "$stage"
