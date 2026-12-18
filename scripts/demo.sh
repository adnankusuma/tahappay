#!/usr/bin/env bash
# End-to-end demo on Stellar testnet.
#
# Walks one job through every path the contract has: fund, submit,
# approve, submit, dispute, resolve. Prints the contract id and every
# transaction hash so each step can be checked on an explorer.
#
# Needs: Stellar CLI 30.1.0, and two funded testnet identities
# named payer and freelancer (see README). Run it the way the
# README shows, from an empty environment with only PATH and
# HOME passed in; it prints every program it resolved and the
# CLI version it found.
#
# Bash applies SHELLOPTS and BASHOPTS from the environment, and
# starts tracing with the PS4 prompt and BASH_XTRACEFD file
# descriptor it was handed, before the first line here runs. The
# trace prompt is expanded for the first command too, so code in
# this script cannot undo that first expansion, and options
# already applied have already shaped how the opening lines are
# read. BASH_ENV names a file bash sources before the first
# line, functions imported as BASH_FUNC_ entries are defined
# before it too, and the dynamic loader families LD_ and DYLD_
# act on the shell itself before it starts; none of those
# families can be unset by wildcard from the calling shell, so
# the README invocation starts from an empty environment
# instead of an unset list. The lines below are the second
# layer, for a run that skipped that: tracing off, the trace
# prompt and file descriptor reset, posix mode and the pattern
# and glob options that change what the script text means
# turned off, aliases and traps cleared, and the field
# separator put back to the default, before anything else
# executes, and refusals for the steering variables that can
# still be named here.
set +x
unset BASH_XTRACEFD ENV POSIXLY_CORRECT
PS4='+ '
IFS=$' \t\n'
shopt -u nocasematch nocaseglob extglob failglob nullglob dotglob \
  globstar expand_aliases extdebug sourcepath promptvars direxpand \
  autocd cdspell checkwinsize histappend cmdhist lithist 2>/dev/null || true
unalias -a 2>/dev/null || true
trap - DEBUG ERR EXIT RETURN
set +a +b +C +f +h +H +k +m +t +v +B +E +P +T
set +o posix
set -euo pipefail
# A planted TMPDIR would put the temporary files this script and
# the CLI make in a directory somebody else chose, and
# GLOBIGNORE would silently drop names from pathname expansion.
# Neither gets a say. The locale is pinned so pattern ranges and
# sorting mean the same thing on every machine.
unset TMPDIR GLOBIGNORE
LC_ALL=C
export LC_ALL
# The inherited umask decides who else can write the files this
# script and the build create. Under a loose umask the built
# wasm could be writable by another local account between the
# hash check below and the deploy that uploads it, which would
# put different code on testnet than the hash that was checked.
# New files here are owner-only. A core dump is refused the same
# way: the CLI loads the payer and freelancer secret keys, and a
# crash dump left in the working directory would carry them to
# whoever can read that directory.
umask 077
ulimit -c 0
# BASH_ENV names a file bash sources before the first line here,
# and functions imported through the environment as BASH_FUNC_...
# entries are defined before it too. Either one could redefine
# the programs and builtins this script relies on, stellar and
# python3 included, so both are refused rather than worked
# around: what they already changed in this shell cannot be
# undone from inside it. This script defines no functions yet,
# so any function present now arrived through the environment.
if [ -n "${BASH_ENV+x}" ]; then
  echo "refusing to run with BASH_ENV set; unset it and try again" >&2
  exit 1
fi
if [ -n "$(compgen -A function)" ]; then
  echo "refusing to run with functions imported through the environment (BASH_FUNC_...); unset them and try again" >&2
  exit 1
fi
# Dynamic loader variables can load code into, or steer library
# resolution for, every program this script runs. They are refused
# rather than unset: the loader has already applied them to this
# shell before the first line ran, so clearing them here would
# protect the children while leaving the shell itself, and anything
# it already loaded, under settings nobody chose. The whole LD_
# and DYLD_ families are refused by prefix, and GLIBC_TUNABLES
# with them, not just the well-known names. Unset them in the
# calling shell and run the demo again.
for var in "${!LD_@}" "${!DYLD_@}" GLIBC_TUNABLES; do
  if [ -n "${!var+x}" ]; then
    echo "refusing to run with $var set; unset it and try again" >&2
    exit 1
  fi
done
# PATH decides which stellar, python3, and core utilities run. A
# relative or empty entry means the current directory, wherever
# this script was started from, can supply a planted program
# under a trusted name, so every entry must be an absolute
# directory. What the absolute entries contain is still the
# caller's choice; run with a clean PATH and check the resolved
# paths printed below.
if [ -z "${PATH:-}" ]; then
  echo "refusing to run with PATH unset or empty; set a clean PATH of absolute directories and try again" >&2
  exit 1
fi
path_rest=$PATH
while :; do
  case $path_rest in
    *:*)
      path_entry=${path_rest%%:*}
      path_rest=${path_rest#*:}
      path_more=1
      ;;
    *)
      path_entry=$path_rest
      path_more=
      ;;
  esac
  case $path_entry in
    /*) ;;
    *)
      printf 'refusing to run with a relative or empty PATH entry (%q); set a clean PATH of absolute directories and try again\n' "$path_entry" >&2
      exit 1
      ;;
  esac
  [ -n "$path_more" ] || break
done
unset path_rest path_entry path_more
# Resolve every program this script runs to an absolute path now,
# before anything else executes, and use those paths from here
# on. A later change of directory cannot then change which
# program a name means, and every resolved path is printed so
# the set can be checked against what was expected.
resolve_tool() {
  local name=$1 optional=${2:-} path
  if ! path=$(command -v "$name"); then
    if [ -z "$optional" ]; then
      echo "could not find $name on PATH; refusing" >&2
    fi
    return 1
  fi
  case $path in
    /*) ;;
    *)
      printf '%s resolved to %q, not an absolute path; refusing\n' "$name" "$path" >&2
      return 1
      ;;
  esac
  if [ ! -x "$path" ] || [ -d "$path" ]; then
    printf '%s resolved to %q, which is not an executable file; refusing\n' "$name" "$path" >&2
    return 1
  fi
  printf '%s' "$path"
}
STELLAR_BIN=$(resolve_tool stellar)
PYTHON3_BIN=$(resolve_tool python3)
ENV_BIN=$(resolve_tool env)
SED_BIN=$(resolve_tool sed)
MKTEMP_BIN=$(resolve_tool mktemp)
CAT_BIN=$(resolve_tool cat)
RM_BIN=$(resolve_tool rm)
DATE_BIN=$(resolve_tool date)
CUT_BIN=$(resolve_tool cut)
CMP_BIN=$(resolve_tool cmp)
HEAD_BIN=$(resolve_tool head)
MKFIFO_BIN=$(resolve_tool mkfifo)
SLEEP_BIN=$(resolve_tool sleep)
# The hash and time limit tools go through the same resolution
# as everything else: an absolute executable path or a refusal,
# never a name the shell looks up again later. Either spelling
# of each is accepted, sha256sum or shasum, timeout or gtimeout.
if SHA256_BIN=$(resolve_tool sha256sum optional); then
  SHA256_MODE=sum
elif SHA256_BIN=$(resolve_tool shasum optional); then
  SHA256_MODE=shasum
else
  echo "could not find sha256sum or shasum on PATH; refusing" >&2
  exit 1
fi
# CLI calls get a time limit where the timeout command is
# available, so a hung connection cannot hang the demo forever.
# Where it is not available the demo still runs, and says so.
if ! TIMEOUT_BIN=$(resolve_tool timeout optional); then
  if ! TIMEOUT_BIN=$(resolve_tool gtimeout optional); then
    TIMEOUT_BIN=
  fi
fi
if [ -z "$TIMEOUT_BIN" ]; then
  echo "no timeout command found; CLI calls run without a time limit" >&2
fi
# The contract build runs cargo and rustc under the Stellar CLI,
# found by name on this same PATH. They are resolved and printed
# here, before the version check and the build, so which compiler
# the build will use is part of the record instead of a surprise
# inside the CLI. Git, the C compiler, and wasm-opt can also be
# reached by a build, cargo fetching and build scripts included;
# when they are present they are resolved and printed too, and
# when they are absent the build simply has none to reach.
CARGO_BIN=$(resolve_tool cargo)
RUSTC_BIN=$(resolve_tool rustc)
GIT_BIN=
CC_BIN=
WASM_OPT_BIN=
if path=$(resolve_tool git optional); then GIT_BIN=$path; fi
if path=$(resolve_tool cc optional); then CC_BIN=$path; fi
if path=$(resolve_tool wasm-opt optional); then WASM_OPT_BIN=$path; fi
unset path
# Nothing untrusted is echoed raw, resolved paths included.
# Anything the CLI or the RPC behind it prints, and any path a
# planted directory name carries, could hold terminal control
# sequences, so control characters other than tab and newline
# are stripped before printing, carriage return included
# because it overwrites the line just printed. That covers the
# C1 controls, the bidi marks, overrides, and isolates, and the
# invisible characters that reshape or hide text without
# showing: line and paragraph separators, zero-width
# characters, the word joiner and the invisible operators
# beside it, the soft hyphen, the byte order mark, tag
# characters, interlinear annotation marks, the deprecated
# format characters, the Mongolian vowel separator and its
# free variation selectors, the combining grapheme joiner,
# variation selectors, the filler characters that render as
# blank space while carrying no text, and the format marks
# other scripts carry: the Arabic number and end-of-ayah
# marks, the Syriac abbreviation mark, the Arabic pound and
# piastre marks and the Arabic disputed end of ayah, the
# Brahmi number sign and number joiner, the Egyptian
# hieroglyph format controls, the shorthand format controls,
# the musical begin and end marks, and the Khmer inherent
# vowel marks. Those arrive as multi-byte UTF-8 sequences a
# byte-wise tr cannot name, so the filtering goes through
# Python 3, which this script already needs. It reads a chunk
# at a time, so a long stream is cleaned as it arrives rather
# than loaded whole. Bytes that are not valid UTF-8 do not pass
# through: a lone byte in the C1 range is a control character
# to a terminal that reads it that way, and the decoder hands
# such bytes back as surrogates, which the filter below turns
# into the replacement character instead of re-emitting the
# raw byte. Values the script acts on are shape-checked
# separately.
clean_stream() {
  "$PYTHON3_BIN" -I -c '
import codecs, sys
decoder = codecs.getincrementaldecoder("utf-8")("surrogateescape")
def kept(data):
    return "".join(
        "\ufffd" if 0xDC80 <= ord(c) <= 0xDCFF else c
        for c in data
        if c in "\t\n"
        or 0xDC80 <= ord(c) <= 0xDCFF
        or not (
            ord(c) < 0x20
            or 0x7F <= ord(c) <= 0x9F
            or ord(c) in (0x00AD, 0x034F, 0x061C, 0x06DD, 0x070F,
                          0x0890, 0x0891, 0x08E2, 0x115F, 0x1160,
                          0x17B4, 0x17B5, 0x3164, 0xFEFF,
                          0xFFA0, 0x110BD, 0x110CD)
            or 0x0600 <= ord(c) <= 0x0605
            or 0x180B <= ord(c) <= 0x180F
            or 0x200B <= ord(c) <= 0x200F
            or 0x2028 <= ord(c) <= 0x202E
            or 0x2060 <= ord(c) <= 0x206F
            or 0xFE00 <= ord(c) <= 0xFE0F
            or 0xFFF0 <= ord(c) <= 0xFFFB
            or 0xE0000 <= ord(c) <= 0xE007F
            or 0xE0100 <= ord(c) <= 0xE01EF
            or 0x13430 <= ord(c) <= 0x1343F
            or 0x1BCA0 <= ord(c) <= 0x1BCA3
            or 0x1D173 <= ord(c) <= 0x1D182
        )
    )
while True:
    chunk = sys.stdin.buffer.read(65536)
    if not chunk:
        break
    sys.stdout.buffer.write(
        kept(decoder.decode(chunk)).encode("utf-8", "surrogateescape"))
sys.stdout.buffer.write(
    kept(decoder.decode(b"", True)).encode("utf-8", "surrogateescape"))
'
}
print_clean() {
  printf '%s' "$1" | clean_stream
}

# Every resolved program is printed, cleaned, so the whole set
# can be checked against what was expected, not just the CLI
# and Python. The absolute PATH directories are the caller's
# choice; this list is where that choice becomes visible.
print_clean "Stellar CLI: $STELLAR_BIN"; echo
print_clean "Python 3:    $PYTHON3_BIN"; echo
print_clean "env:         $ENV_BIN"; echo
print_clean "sed:         $SED_BIN"; echo
print_clean "mktemp:      $MKTEMP_BIN"; echo
print_clean "cat:         $CAT_BIN"; echo
print_clean "rm:          $RM_BIN"; echo
print_clean "date:        $DATE_BIN"; echo
print_clean "cut:         $CUT_BIN"; echo
print_clean "cmp:         $CMP_BIN"; echo
print_clean "head:        $HEAD_BIN"; echo
print_clean "mkfifo:      $MKFIFO_BIN"; echo
print_clean "sleep:       $SLEEP_BIN"; echo
print_clean "sha256 tool: $SHA256_BIN"; echo
print_clean "cargo:       $CARGO_BIN"; echo
print_clean "rustc:       $RUSTC_BIN"; echo
if [ -n "$TIMEOUT_BIN" ]; then
  print_clean "timeout:     $TIMEOUT_BIN"; echo
fi
if [ -n "$GIT_BIN" ]; then
  print_clean "git:         $GIT_BIN"; echo
fi
if [ -n "$CC_BIN" ]; then
  print_clean "cc:          $CC_BIN"; echo
fi
if [ -n "$WASM_OPT_BIN" ]; then
  print_clean "wasm-opt:    $WASM_OPT_BIN"; echo
fi
# A BASH_FUNC_ entry whose name is not a valid function name is
# not imported as a function, so the check at the top cannot see
# it. Look at the environment itself as well, now that env and
# sed are resolved, and refuse any such entry still present.
bash_func_vars=$("$ENV_BIN" | "$SED_BIN" -n 's/^\(BASH_FUNC_[A-Za-z0-9_]*\)=.*/\1/p')
if [ -n "$bash_func_vars" ]; then
  echo "refusing to run with BASH_FUNC_ entries in the environment; unset them and try again" >&2
  exit 1
fi
unset bash_func_vars
# A planted CDPATH could send this cd into a different tree that
# happens to hold a scripts directory, so it does not get a say.
unset CDPATH
case $0 in
  */*)
    script_dir=${0%/*}
    [ -n "$script_dir" ] || script_dir=/
    ;;
  *)
    script_dir=.
    ;;
esac
cd -- "$script_dir/.."
unset script_dir

# Testnet only, hardcoded. This script spends from local identities,
# so it must never be pointed at mainnet by an environment variable.
# Environment must not redirect this script: a planted STELLAR_RPC_URL
# or passphrase in the environment or a .env file would otherwise win
# over the testnet network config. Clear them and pass the RPC and
# passphrase explicitly on every network call below.
#
# Capture the variable list in an assignment first. In a for loop
# over a command substitution, a failing env or sed would silently
# produce an empty list and the script would carry on with the
# planted variables still set.
# The same sweep covers CARGO_, RUST, and GIT_ variables by
# prefix, not by a list of names. Cargo and rustc read dozens of
# them, wrappers, linker and flag settings, home and toolchain
# pointers, log settings, and a name list would miss the next
# one. A planted value in any of them could run code during the
# contract build or swap the compiler under it. GIT_ variables
# can point git at other config, hooks, and template directories,
# which cargo and the CLI may run into while fetching or building.
PLANTED_VARS=$("$ENV_BIN" | "$SED_BIN" -n 's/^\(STELLAR_[A-Za-z0-9_]*\|CARGO_[A-Za-z0-9_]*\|RUST[A-Za-z0-9_]*\|GIT_[A-Za-z0-9_]*\)=.*/\1/p')
for var in $PLANTED_VARS; do
  unset "$var"
done
# The CLI reads identity and network config from XDG_CONFIG_HOME
# when it is set, so a planted value could point the demo at a
# different set of identities than the ones in the home directory.
unset XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME XDG_STATE_HOME
unset XDG_RUNTIME_DIR XDG_CONFIG_DIRS XDG_DATA_DIRS
# Toolchain pointers the prefix sweep does not cover get named
# here: the C compiler, linker, archiver and binutils a build
# script might call, in their plain, host, target, and
# for-build spellings.
# A planted CA bundle or CA directory for the CLI network calls
# does not ride along either.
unset CC CXX CPP AS AR LD RANLIB STRIP NM OBJCOPY OBJDUMP
unset HOST_CC HOST_CXX HOST_CPP HOST_AS HOST_AR HOST_LD
unset HOST_RANLIB HOST_STRIP HOST_NM HOST_OBJCOPY HOST_OBJDUMP
unset TARGET_CC TARGET_CXX TARGET_CPP TARGET_AS TARGET_AR TARGET_LD
unset TARGET_RANLIB TARGET_STRIP TARGET_NM TARGET_OBJCOPY TARGET_OBJDUMP
unset CC_FOR_BUILD CXX_FOR_BUILD CPP_FOR_BUILD AS_FOR_BUILD
unset AR_FOR_BUILD LD_FOR_BUILD RANLIB_FOR_BUILD STRIP_FOR_BUILD
unset NM_FOR_BUILD OBJCOPY_FOR_BUILD OBJDUMP_FOR_BUILD
unset SSL_CERT_FILE SSL_CERT_DIR
# OpenSSL reads its config, module, and engine paths from these.
# A planted config or engine could load code into the CLI network
# calls or change how certificates are checked.
unset OPENSSL_CONF OPENSSL_MODULES OPENSSL_ENGINES
# SSLKEYLOGFILE names a file OpenSSL appends TLS session secrets
# to; a planted value would write those secrets wherever it
# points. SHELL, EDITOR, and VISUAL name programs other tools
# run for a shell or an edit, PAGER names the program long
# output is piped through, and LESSOPEN names a preprocessor
# less runs on files it opens. The CLI, cargo, and git can all
# reach one of those while this script runs, so none of them
# rides along either.
unset SSLKEYLOGFILE SHELL EDITOR VISUAL PAGER LESSOPEN
# The CLI loads .env files from parent directories of the working
# directory, not just the repo root. A .env in any ancestor could
# set STELLAR_SEND, STELLAR_SIGN_WITH_KEY, STELLAR_AUTH_MODE or
# STELLAR_RPC_HEADERS, point XDG_CONFIG_HOME at other identities,
# or set RUSTC_WRAPPER to run code at build time, and explicit
# flags do not override all of those. Refuse if any ancestor of
# the repo root, the repo root included, carries a .env.
REPO_ROOT=$(pwd -P)
dir="$REPO_ROOT"
while :; do
  if [ -e "$dir/.env" ] || [ -L "$dir/.env" ]; then
    print_clean "a .env file in $dir could redirect the CLI; refusing" >&2
    echo >&2
    exit 1
  fi
  [ "$dir" = "/" ] && break
  dir=${dir%/*}
  [ -n "$dir" ] || dir=/
done
if [ -e .stellar ] || [ -L .stellar ]; then
  echo "a .stellar entry in the repo root could redirect identities; refusing" >&2
  exit 1
fi
# Rustup also reads an extensionless rust-toolchain file, and
# that file wins over rust-toolchain.toml when both sit in the
# repo root. The pinned contents check further down reads only
# the .toml file, so an extensionless file beside it could
# swap the compiler under the build while the check still
# passed. Any such entry, file or link, is refused here.
if [ -e rust-toolchain ] || [ -L rust-toolchain ]; then
  echo "a rust-toolchain entry in the repo root could override the pinned toolchain; refusing" >&2
  exit 1
fi
# A cargo config in the repo could set a rustc wrapper or linker
# and run code at build time. Ancestor cargo configs are a known
# residual: they are also where legitimate wrappers such as sccache
# are configured, so this script refuses only its own repo root
# and leaves the ancestors to the person running it.
if [ -e .cargo/config.toml ] || [ -L .cargo/config.toml ] || \
   [ -e .cargo/config ] || [ -L .cargo/config ]; then
  echo "a cargo config in the repo root could redirect the build; refusing" >&2
  exit 1
fi
# Identity config comes from the home directory in the passwd
# entry, never from the HOME variable, so a planted HOME cannot
# swap in a different set of identities. The config directory is
# passed explicitly on every CLI call below.
PASSWD_HOME=$("$PYTHON3_BIN" -I -c 'import os, pwd; print(pwd.getpwuid(os.getuid()).pw_dir)')
if [ -z "$PASSWD_HOME" ] || [ "${PASSWD_HOME#/}" = "$PASSWD_HOME" ]; then
  echo "could not read the home directory from the passwd entry; refusing" >&2
  exit 1
fi
# The config directory below is pinned to the passwd entry, but
# cargo, rustup, and the CLI cache still follow HOME. A planted
# HOME could therefore steer the build and the cache even with
# the identities pinned, so a disagreement is a refusal, not a
# warning. Generate the identities from a normal shell, where
# HOME is the account home, and they land where this script reads.
if [ "${HOME:-}" != "$PASSWD_HOME" ]; then
  printf 'HOME (%q) differs from the passwd-entry home (%q); refusing\n' "${HOME:-}" "$PASSWD_HOME" >&2
  exit 1
fi
CONFIG_DIR="$PASSWD_HOME/.config/stellar"
NETWORK="testnet"
RPC_URL="https://soroban-testnet.stellar.org"
PASSPHRASE="Test SDF Network ; September 2015"
# The native XLM token contract on testnet, pinned. The lookup
# below must return exactly this id: a well-formed contract id
# for some other asset, from a steered CLI config or RPC, would
# otherwise deploy the job against the wrong token while every
# shape check still passed.
EXPECTED_TOKEN="CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"
# Identity names are hardcoded like the network. An environment
# override could point the demo at a different local identity, or at
# a raw secret key that would land in the process list.
PAYER_IDENTITY="payer"
FREELANCER_IDENTITY="freelancer"
# The wasm hash published in the README. The built artifact must
# match it exactly before anything is deployed, so this script can
# never put different code on testnet than the page and the README
# describe.
EXPECTED_WASM_HASH="e5bf34861588e4b07af095490314549b49956f930a847aa00554adb13e36504f"

sha256() {
  if [ "$SHA256_MODE" = sum ]; then
    "$SHA256_BIN" "$@" | "$CUT_BIN" -d' ' -f1
  else
    "$SHA256_BIN" -a 256 "$@" | "$CUT_BIN" -d' ' -f1
  fi
}

# Run the CLI with a time limit, keep stdout for the caller, and
# print stderr only after stripping control characters. Every
# CLI call in this script goes through here, the contract build
# included, so build output gets the same cleaning and limit as
# the network calls. The build passes a longer limit than the
# network calls: a cold build compiles every dependency first.
#
# Both answers are capped at 1000000 bytes, the same bound the
# JavaScript demo puts on response bodies. Every answer this
# script reads is an address, a job record, or build output,
# all far below that; a CLI or RPC streaming more is not
# answering the question that was asked. The cap is enforced
# while the CLI runs, not measured after it exits: each stream
# goes through a pipe whose reader keeps at most one byte past
# the cap, so the temporary file never grows past that however
# much the CLI writes, and a writer that keeps going meets a
# closed pipe instead of filling the disk. Measuring after the
# fact would protect memory and the terminal but not the disk.
# One byte past the cap is kept so the size check below can
# tell an answer exactly at the cap, which passes, from one
# over it, which fails the run outright with the limit named
# instead of truncating quietly and carrying on with half an
# answer. That check runs before the CLI status is returned,
# so a CLI that dies on the closed pipe, or that truncates its
# own answer and exits zero, is still refused by name. Stderr
# is then streamed through the cleaner a chunk at a time under
# the same cap.
#
# Every call except the contract build also runs under a file
# size limit in its own subshell. The limit counts 1024 byte
# blocks, so 977 blocks is 1000448 bytes: an answer at the cap
# passes, growth stops just past it, and the size check still
# names the limit when the CLI dies on SIGXFSZ or ignores it
# and exits zero with a truncated file. The build is the one
# exception, because the compiler legitimately writes artifact
# files far larger than the output cap and a file size limit
# cannot tell those apart from the answer streams. Build
# stdout and stderr still go through the capped pipes above,
# so the answer files stay bounded there too.
OUTPUT_LIMIT=1000000
run_stellar() {
  local limit="$1"; shift
  local work_dir out_file err_file out_fifo err_fifo
  local status sizes out_size err_size
  local head_out_pid head_err_pid wait_rounds
  # Several callers run this function inside a condition to keep
  # the CLI status, and bash turns set -e off for the whole
  # function body in that case. The setup steps therefore check
  # their own status: a failed mktemp left to set -e would carry
  # on with an empty work directory and answer paths at the
  # filesystem root instead of stopping here.
  if ! work_dir=$("$MKTEMP_BIN" -d) || [ -z "$work_dir" ]; then
    echo "could not create a temporary directory; refusing" >&2
    return 1
  fi
  out_file="$work_dir/stdout"
  err_file="$work_dir/stderr"
  out_fifo="$work_dir/stdout.pipe"
  err_fifo="$work_dir/stderr.pipe"
  if ! "$MKFIFO_BIN" "$out_fifo" "$err_fifo"; then
    echo "could not create the output pipes; refusing" >&2
    "$RM_BIN" -rf "$work_dir"
    return 1
  fi
  "$HEAD_BIN" -c $((OUTPUT_LIMIT + 1)) < "$out_fifo" > "$out_file" &
  head_out_pid=$!
  "$HEAD_BIN" -c $((OUTPUT_LIMIT + 1)) < "$err_fifo" > "$err_file" &
  head_err_pid=$!
  # -k sends KILL ten seconds after the TERM at the limit, so
  # a CLI that ignores TERM still dies instead of hanging the
  # demo past its own time limit.
  if [ "${1:-}" = "contract" ] && [ "${2:-}" = "build" ]; then
    if [ -n "$TIMEOUT_BIN" ]; then
      if "$TIMEOUT_BIN" -k 10s "$limit" "$STELLAR_BIN" "$@" \
          >"$out_fifo" 2>"$err_fifo"; then
        status=0
      else
        status=$?
      fi
    else
      if "$STELLAR_BIN" "$@" >"$out_fifo" 2>"$err_fifo"; then
        status=0
      else
        status=$?
      fi
    fi
  elif [ -n "$TIMEOUT_BIN" ]; then
    if ( ulimit -f 977; exec "$TIMEOUT_BIN" -k 10s "$limit" \
        "$STELLAR_BIN" "$@" ) >"$out_fifo" 2>"$err_fifo"; then
      status=0
    else
      status=$?
    fi
  else
    if ( ulimit -f 977; exec "$STELLAR_BIN" "$@" ) \
        >"$out_fifo" 2>"$err_fifo"; then
      status=0
    else
      status=$?
    fi
  fi
  # The pipe readers finish when every writer closes the pipe.
  # A process the CLI left behind holding stdout or stderr
  # open must not hold this function open with it, so the wait
  # is bounded and the readers are stopped after it. What they
  # kept is already capped either way.
  wait_rounds=0
  while kill -0 "$head_out_pid" 2>/dev/null || \
      kill -0 "$head_err_pid" 2>/dev/null; do
    if [ "$wait_rounds" -ge 50 ]; then
      kill "$head_out_pid" "$head_err_pid" 2>/dev/null || true
      break
    fi
    "$SLEEP_BIN" 0.1
    wait_rounds=$((wait_rounds + 1))
  done
  wait "$head_out_pid" 2>/dev/null || true
  wait "$head_err_pid" 2>/dev/null || true
  # The size reading gets the same explicit check as the setup
  # above. Left to set -e in a condition caller, a failed
  # reading would leave both sizes empty, the cap comparison
  # below would error and read as false, and an answer of any
  # size would pass the cap it exists to enforce.
  if ! sizes=$("$PYTHON3_BIN" -I -c \
      'import os, sys; print(os.path.getsize(sys.argv[1]), os.path.getsize(sys.argv[2]))' \
      "$out_file" "$err_file"); then
    echo "could not measure the CLI output; refusing" >&2
    "$RM_BIN" -rf "$work_dir"
    return 1
  fi
  out_size=${sizes%% *}
  err_size=${sizes##* }
  case $out_size in
    ''|*[!0-9]*)
      echo "could not measure the CLI output; refusing" >&2
      "$RM_BIN" -rf "$work_dir"
      return 1
      ;;
  esac
  case $err_size in
    ''|*[!0-9]*)
      echo "could not measure the CLI output; refusing" >&2
      "$RM_BIN" -rf "$work_dir"
      return 1
      ;;
  esac
  if [ "$out_size" -gt "$OUTPUT_LIMIT" ] || \
     [ "$err_size" -gt "$OUTPUT_LIMIT" ]; then
    echo "CLI output is larger than the $OUTPUT_LIMIT byte limit this demo will read; refusing" >&2
    "$RM_BIN" -rf "$work_dir"
    return 1
  fi
  if [ -s "$err_file" ]; then
    clean_stream < "$err_file" >&2
    echo >&2
  fi
  "$CAT_BIN" "$out_file"
  "$RM_BIN" -rf "$work_dir"
  return "$status"
}

stellar_cli() {
  run_stellar 120 "$@"
}

# The toolchain file decides which compiler builds the contract.
# A path key in it would point rustup at a planted toolchain,
# and a drifted channel or target list would build with a
# compiler nobody pinned, so the file must exist and match the
# pinned contents byte for byte, the same comparison CI makes,
# before the build or any CLI call.
if [ ! -f rust-toolchain.toml ]; then
  echo "rust-toolchain.toml is missing; refusing to build without the pinned toolchain" >&2
  exit 1
fi
if ! printf '[toolchain]\nchannel = "1.100.1"\ntargets = ["wasm32v1-none"]\n' \
    | "$CMP_BIN" -s - rust-toolchain.toml; then
  echo "rust-toolchain.toml does not match the pinned toolchain; refusing" >&2
  exit 1
fi

# The recorded run used Stellar CLI 30.1.0, and the flags and
# output shapes below are the ones that version produces. Any
# other version is refused before it is asked to do anything,
# rather than trusted to mean the same thing by the same flags.
# The version line is printed, cleaned like every other CLI
# answer, so the run records what actually ran.
if ! CLI_VERSION=$(run_stellar 30 --version); then
  echo "could not read the Stellar CLI version; refusing" >&2
  exit 1
fi
CLI_VERSION_LINE=${CLI_VERSION%%$'\n'*}
print_clean "Stellar CLI version: $CLI_VERSION_LINE"; echo
if ! [[ "$CLI_VERSION_LINE" =~ ^stellar\ 30\.1\.0(\ \(.+\))?$ ]]; then
  echo "Stellar CLI 30.1.0 is required; refusing to run with the version above" >&2
  exit 1
fi
unset CLI_VERSION CLI_VERSION_LINE

PAYER=$(stellar_cli keys address --config-dir "$CONFIG_DIR" "$PAYER_IDENTITY")
FREELANCER=$(stellar_cli keys address --config-dir "$CONFIG_DIR" "$FREELANCER_IDENTITY")
# The native XLM token contract on this network.
TOKEN=$(stellar_cli contract id asset --config-dir "$CONFIG_DIR" --asset native --network "$NETWORK" --rpc-url "$RPC_URL" --network-passphrase "$PASSPHRASE")

# Check the shapes before printing or using them. A CLI answer that
# is not an address of the right kind means something is off with
# the local config, and the demo should stop rather than deploy a
# job naming the wrong parties.
if ! [[ "$PAYER" =~ ^G[A-Z2-7]{55}$ ]]; then
  echo "payer identity did not return an account address" >&2
  exit 1
fi
if ! [[ "$FREELANCER" =~ ^G[A-Z2-7]{55}$ ]]; then
  echo "freelancer identity did not return an account address" >&2
  exit 1
fi
if ! [[ "$TOKEN" =~ ^C[A-Z2-7]{55}$ ]]; then
  echo "native token lookup did not return a contract id" >&2
  exit 1
fi
if [ "$TOKEN" != "$EXPECTED_TOKEN" ]; then
  echo "native token lookup returned $TOKEN, not the pinned testnet native token $EXPECTED_TOKEN; refusing" >&2
  exit 1
fi
if [ "$PAYER" = "$FREELANCER" ]; then
  echo "payer and freelancer identities must be different accounts" >&2
  exit 1
fi

echo "Payer:      $PAYER"
echo "Freelancer: $FREELANCER"
echo "Token:      $TOKEN"

echo "Building..."
# Build stdout is captured and printed through the same cleaner
# as build stderr, which run_stellar already cleans. Left
# attached to the terminal it would carry whatever control,
# bidi, or invisible sequences the build or a build script
# printed straight to the reader. The build status is kept and
# returned as this script's status on failure.
if BUILD_OUT=$(run_stellar 600 contract build --locked --config-dir "$CONFIG_DIR"); then
  BUILD_STATUS=0
else
  BUILD_STATUS=$?
fi
if [ -n "$BUILD_OUT" ]; then
  print_clean "$BUILD_OUT"
  echo
fi
unset BUILD_OUT
if [ "$BUILD_STATUS" -ne 0 ]; then
  exit "$BUILD_STATUS"
fi
unset BUILD_STATUS

WASM=target/wasm32v1-none/release/tahappay.wasm
BUILT_HASH=$(sha256 "$WASM")
if [ "$BUILT_HASH" != "$EXPECTED_WASM_HASH" ]; then
  echo "built wasm hash $BUILT_HASH does not match the published $EXPECTED_WASM_HASH; refusing to deploy" >&2
  exit 1
fi
echo "Wasm hash matches the published pin."
# The hash was read from the build output path, which may have
# existed with loose permissions from before this script set its
# umask. Deploying from that same path would let another local
# account swap the file between the hash check and the CLI
# reading it. The verified bytes are copied into the private
# config directory, hashed again there, and deployed from the
# copy in a fresh owner-only temporary directory, so what
# uploads is what was checked.
if ! WASM_DIR=$("$MKTEMP_BIN" -d) || [ -z "$WASM_DIR" ]; then
  echo "could not create a temporary directory for the wasm copy; refusing" >&2
  exit 1
fi
"$PYTHON3_BIN" -I -c '
import os, sys
src, dst = sys.argv[1], sys.argv[2]
data = open(src, "rb").read()
fd = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
with os.fdopen(fd, "wb") as f:
    f.write(data)
' "$WASM" "$WASM_DIR/tahappay.wasm"
if [ "$(sha256 "$WASM_DIR/tahappay.wasm")" != "$EXPECTED_WASM_HASH" ]; then
  echo "copied wasm hash does not match the published $EXPECTED_WASM_HASH; refusing to deploy" >&2
  exit 1
fi
WASM="$WASM_DIR/tahappay.wasm"

# Two milestones: 3 XLM and 7 XLM, in stroops. Review window one hour,
# deadline one day from now.
DEADLINE=$(( $("$DATE_BIN" +%s) + 86400 ))

echo "Deploying..."
CONTRACT=$(stellar_cli contract deploy \
  --no-cache \
  --config-dir "$CONFIG_DIR" \
  --wasm "$WASM" \
  --source "$PAYER_IDENTITY" \
  --network "$NETWORK" \
  --rpc-url "$RPC_URL" \
  --network-passphrase "$PASSPHRASE" \
  --inclusion-fee 100000 \
  --resource-fee 1000000000 \
  -- \
  --payer "$PAYER" \
  --freelancer "$FREELANCER" \
  --token "$TOKEN" \
  --amounts '["30000000","70000000"]' \
  --review_window 3600 \
  --deadline "$DEADLINE" \
  --fund_by "$DEADLINE")
if ! [[ "$CONTRACT" =~ ^C[A-Z2-7]{55}$ ]]; then
  echo "deploy did not return a contract id" >&2
  exit 1
fi
echo "Contract:   $CONTRACT"

# --send is explicit both ways. Without it, a STELLAR_SEND value
# reaching the CLI could turn a funding call into a simulation that
# still prints like a success, or turn a read into a paid send.
invoke() {
  local source="$1"; shift
  local out status
  if out=$(stellar_cli contract invoke \
    --no-cache \
    --config-dir "$CONFIG_DIR" \
    --send yes \
    --id "$CONTRACT" \
    --source "$source" \
    --network "$NETWORK" \
    --rpc-url "$RPC_URL" \
    --network-passphrase "$PASSPHRASE" \
    --inclusion-fee 100000 \
    --resource-fee 50000000 \
    -- "$@" 2>&1); then
    status=0
  else
    status=$?
  fi
  if [ -n "$out" ]; then
    print_clean "$out"
    echo
  fi
  return "$status"
}

invoke_view() {
  local source="$1"; shift
  stellar_cli contract invoke \
    --no-cache \
    --config-dir "$CONFIG_DIR" \
    --send no \
    --id "$CONTRACT" \
    --source "$source" \
    --network "$NETWORK" \
    --rpc-url "$RPC_URL" \
    --network-passphrase "$PASSPHRASE" \
    --inclusion-fee 100000 \
    --resource-fee 50000000 \
    -- "$@"
}

echo "Checking the deployed job terms before funding..."
TERMS=$(invoke_view "$PAYER_IDENTITY" get_job)
# Explicit checks with a nonzero exit, not assert: PYTHONOPTIMIZE
# strips assert statements, which would turn this into a no-op.
# The -I flag keeps user site packages and PYTHON* variables out.
PAYER="$PAYER" FREELANCER="$FREELANCER" TOKEN="$TOKEN" DEADLINE="$DEADLINE" "$PYTHON3_BIN" -I -c '
import json, os, sys
job = json.load(sys.stdin)
def check(condition, label):
    if not condition:
        print("terms check failed:", label, file=sys.stderr)
        sys.exit(1)
check(job["payer"] == os.environ["PAYER"], "payer")
check(job["freelancer"] == os.environ["FREELANCER"], "freelancer")
check(job["token"] == os.environ["TOKEN"], "token")
check(job["funded"] is False, "funded")
check([int(m["amount"]) for m in job["milestones"]] == [30000000, 70000000], "amounts")
check(int(job["total"]) == 100000000, "total")
check(int(job["review_window"]) == 3600, "review window")
check(int(job["deadline"]) == int(os.environ["DEADLINE"]), "deadline")
check(int(job["fund_by"]) == int(os.environ["DEADLINE"]), "fund by")
' <<< "$TERMS"

echo "Funding 10 XLM..."
invoke "$PAYER_IDENTITY" fund

# In a real job this is the SHA-256 of the delivered file or commit.
PROOF1=$(printf 'milestone one delivery' | sha256)
PROOF2=$(printf 'milestone two delivery' | sha256)

echo "Freelancer submits milestone 1 (proof $PROOF1)..."
invoke "$FREELANCER_IDENTITY" submit_proof --index 0 --proof_hash "$PROOF1"

echo "Payer approves milestone 1, 3 XLM released..."
invoke "$PAYER_IDENTITY" approve --index 0 --proof_hash "$PROOF1"

echo "Freelancer submits milestone 2 (proof $PROOF2)..."
invoke "$FREELANCER_IDENTITY" submit_proof --index 1 --proof_hash "$PROOF2"

echo "Payer disputes milestone 2..."
invoke "$PAYER_IDENTITY" dispute --index 1 --proof_hash "$PROOF2"

echo "Both sides settle 60/40..."
# resolve needs both signatures. The CLI signs with --source and adds
# the second signer through the auth entries it builds from simulation;
# for the demo both identities are local. Pass the identity name, never
# the secret key itself, so no secret lands in the process list.
if RESOLVE_OUT=$(stellar_cli contract invoke \
  --no-cache \
  --config-dir "$CONFIG_DIR" \
  --send yes \
  --id "$CONTRACT" \
  --source "$PAYER_IDENTITY" \
  --sign-with-key "$FREELANCER_IDENTITY" \
  --network "$NETWORK" \
  --rpc-url "$RPC_URL" \
  --network-passphrase "$PASSPHRASE" \
  --inclusion-fee 100000 \
  --resource-fee 50000000 \
  -- resolve --index 1 --freelancer_bps 6000 2>&1); then
  RESOLVE_STATUS=0
else
  RESOLVE_STATUS=$?
fi
print_clean "$RESOLVE_OUT"
echo
if [ "$RESOLVE_STATUS" -ne 0 ]; then
  exit "$RESOLVE_STATUS"
fi

FINAL=$(invoke_view "$PAYER_IDENTITY" get_job)
# Do not print a settled-looking final state, or Done, on a job that
# did not actually settle. The checks run first; only then is the
# state shown.
PAYER="$PAYER" FREELANCER="$FREELANCER" TOKEN="$TOKEN" DEADLINE="$DEADLINE" "$PYTHON3_BIN" -I -c '
import json, os, sys
job = json.load(sys.stdin)
def check(condition, label):
    if not condition:
        print("final check failed:", label, file=sys.stderr)
        sys.exit(1)
states = [m["state"] for m in job["milestones"]]
check(states == ["Released", "Resolved"], "states")
check(job["funded"] is True, "funded")
check(job["payer"] == os.environ["PAYER"], "payer")
check(job["freelancer"] == os.environ["FREELANCER"], "freelancer")
check(job["token"] == os.environ["TOKEN"], "token")
check([int(m["amount"]) for m in job["milestones"]] == [30000000, 70000000], "amounts")
check(int(job["total"]) == 100000000, "total")
check(int(job["review_window"]) == 3600, "review window")
check(int(job["deadline"]) == int(os.environ["DEADLINE"]), "deadline")
check(int(job["fund_by"]) == int(os.environ["DEADLINE"]), "fund by")
' <<< "$FINAL"
BALANCE=$(stellar_cli contract invoke \
  --no-cache \
  --config-dir "$CONFIG_DIR" \
  --send no \
  --id "$TOKEN" \
  --source "$PAYER_IDENTITY" \
  --network "$NETWORK" \
  --rpc-url "$RPC_URL" \
  --network-passphrase "$PASSPHRASE" \
  --inclusion-fee 100000 \
  --resource-fee 50000000 \
  -- balance --id "$CONTRACT")
# The balance string comes from the CLI and the RPC behind it, so
# it is checked against a plain number shape and never echoed raw:
# a hostile answer could carry terminal control sequences.
if ! [[ "$BALANCE" =~ ^\"?[0-9]+\"?$ ]]; then
  echo "contract balance answer was not a plain number; refusing" >&2
  exit 1
fi
if [ "$BALANCE" != '"0"' ] && [ "$BALANCE" != "0" ]; then
  echo "contract balance is not zero at the end" >&2
  exit 1
fi

echo "Final job state:"
# Re-serialize through the JSON parser instead of echoing the raw
# CLI answer, so nothing in it can reach the terminal unescaped.
"$PYTHON3_BIN" -I -c 'import json, sys; print(json.dumps(json.load(sys.stdin), indent=2))' <<< "$FINAL"
echo "Contract balance: $BALANCE"
echo
echo "Done. Contract id: $CONTRACT"
echo "Explorer: https://stellar.expert/explorer/$NETWORK/contract/$CONTRACT"
