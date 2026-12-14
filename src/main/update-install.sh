# Installs a downloaded update once the app has quit. src/main/updates.ts starts it detached:
#   sh -c "<this file>" update-install <app pid> <app bundle> <unpacked update bundle> <log file> [relaunch command...]
# The new bundle is moved next to the old one first, then the old bundle is moved aside and the new
# one renamed into its place; if that last rename fails the old bundle goes back. Every failure
# leaves the old app where it was. The relaunch command runs either way.
trap '' HUP INT TERM
pid=$1
bundle=$2
staged=$3
log=$4
shift 4
dir=$(dirname "$bundle")
name=$(basename "$bundle" .app)
new="$dir/.$name-new.app"
old="$dir/.$name-old.app"

say() {
  printf '%s install: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" >>"$log"
}

while kill -0 "$pid" 2>/dev/null; do sleep 0.2; done
rm -rf "$new" "$old"
if ! mv "$staged" "$new"; then
  say "could not move the update next to the app; kept the old app"
elif ! mv "$bundle" "$old"; then
  say "could not move the old app aside; kept it"
elif ! mv "$new" "$bundle"; then
  mv "$old" "$bundle"
  say "could not move the update into place; put the old app back"
else
  say "installed $bundle"
fi
rm -rf "$new" "$old"
if [ $# -gt 0 ]; then
  say "relaunching"
  exec "$@"
fi
