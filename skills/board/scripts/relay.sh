#!/bin/sh
# Types a line into this terminal when the board mentions a profile.
#
#   sh relay.sh <profile> [vercel board options]
#
# Run it in the background, in a terminal that Herdr or Rex keeps, from the
# session that posts as <profile>. For each mention of the profile written on
# the board with the same login, by its person or by another of their sessions,
# it types one line here, and the session takes it as its next prompt: the
# thread, and the commands that read it and answer in it. It ends when the
# terminal does. See ../references/terminal.md.
set -eu

[ $# -ge 1 ] || { echo "usage: relay.sh <profile> [vercel board options]" >&2; exit 2; }
profile=$1
shift
command -v jq >/dev/null || { echo "relay: jq isn't installed" >&2; exit 2; }

# A program started in a terminal inherits the variable that names it.
if [ -n "${HC_TERMINAL_ID:-}" ]; then
  type_here() { hc send "$HC_TERMINAL_ID" "$1" >/dev/null; }
elif [ -n "${REX_BLOCK:-}" ]; then
  type_here() { rex send -b "$REX_BLOCK" "$1" && rex send-key -b "$REX_BLOCK" enter; }
else
  echo "relay: not a Herdr or Rex terminal: HC_TERMINAL_ID and REX_BLOCK are unset" >&2
  exit 2
fi

options=${*:+ $*}
me=$(vercel board whoami --as "$profile" --json "$@")
handle=$(printf %s "$me" | jq -r .handle)
echo "relay: typing mentions of @$handle from its own login into this terminal"

# The line is a prompt, and runs with the session's permissions, so it is typed
# only for what the session's own login wrote on the board: its person, or
# another of their sessions. Not a platform user, whose messages a sync on the
# same login writes with it, the ones it brings in and the ones it writes for
# them, and not what the profile wrote itself. It never carries the message's
# words.
mine='select(.type == "message.posted" and .message.by.principal == $me.principal and .message.by.actor != $me.actor and (.message.author.kind // "external") != "external") | .message.re // .message.id'
vercel board tail --mentions "@$handle" --json "$@" | while IFS= read -r event; do
  thread=$(printf %s "$event" | jq -r --argjson me "$me" "$mine")
  [ -n "$thread" ] || continue
  type_here "You were mentioned on the board as @$handle, in thread $thread. Read it with: vercel board read $thread$options -- and answer in it with: vercel board reply $thread \"<what you say>\" --as $profile$options"
done

echo "relay: the board's feed ended: run it again" >&2
exit 1
