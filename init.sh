#!/usr/bin/env bash
# Bootstrap the source checkouts without switching branches or updating local work.
set -euo pipefail

die() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

if [[ ${1:-} == --help || ${1:-} == -h ]]; then
  printf 'Usage: %s\nClone missing repositories into Data/ next to this script. Existing checkouts are preserved.\n' "$0"
  exit 0
fi
[[ $# == 0 ]] || die "Unexpected argument. Run $0 --help for usage."
command -v git >/dev/null || die 'Install Git and run this script again.'

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
mkdir -p Data

ensure_repo() {
  local project=$1 branch=$2 required=$3
  local dir=${4:-"Data/${project##*/}"} sparse=${5:-} origin
  local -a options=()

  if [[ -e "$dir/.git" ]]; then
    git -C "$dir" rev-parse --verify --quiet HEAD >/dev/null ||
      die "$dir is not a valid Git checkout."
    origin=$(git -C "$dir" config --get remote.origin.url) ||
      die "$dir has no origin. Expected github.com/$project."
    origin=${origin%/}
    case "${origin%.git}" in
      "https://github.com/$project"|"git@github.com:$project"|"ssh://git@github.com/$project") ;;
      *) die "$dir has a different origin. Expected github.com/$project. Your files were left in place." ;;
    esac
    printf 'Using existing %s\n' "$dir"
  else
    # Git accepts an empty target directory and refuses to overwrite other files.
    if [[ $dir == Data/mods/* ]]; then
      options+=(--depth 1)
      if [[ -n $sparse ]]; then options+=(--sparse --filter=blob:none); fi
    fi
    git clone "${options[@]}" --branch "$branch" "https://github.com/$project.git" "$dir" ||
      die "Could not clone $project into $dir. Check the directory and your GitHub connection."
    if [[ -n $sparse ]]; then
      git -C "$dir" sparse-checkout set "$sparse" || die "Could not check out $sparse in $dir."
    fi
  fi

  [[ -e "$dir/$required" ]] ||
    die "Missing $dir/$required. Check the local checkout of $project (expected branch $branch)."
}

ensure_repo TerraFirmaGreg-Team/Wiki main docs/modern/en_us
ensure_repo Notenoughmail/notenoughmail.github.io main kubejs_tfc
ensure_repo TerraFirmaCraft/Field-Guide main assets/versions/20/en_us
ensure_repo TerraFirmaGreg-Team/Field-Guide-Modern main src
ensure_repo PauAixala/outcropmap master src/worldgen/profiles.ts

# Single-branch clones may lack the published TFC guide used by importGuides.
guide=Data/Field-Guide
pages=refs/remotes/origin/gh-pages
if ! git -C "$guide" show-ref --verify --quiet "$pages"; then
  printf 'Fetching the published TerraFirmaCraft guide (gh-pages)\n'
  git -C "$guide" fetch --no-tags origin "refs/heads/gh-pages:$pages"
fi
git -C "$guide" cat-file -e "$pages:en_us" ||
  die 'The published Field-Guide branch has no English guide.'

mkdir -p Data/mods
failed=0
while read -r name project branch sparse; do
  [[ -n $name && $name != \#* ]] || continue
  # A temporarily unavailable supplementary wiki must not block other sources.
  (ensure_repo "$project" "$branch" "${sparse:-.}" "Data/mods/$name" "$sparse") </dev/null || failed=$((failed+1))
done < src/importers/mods/repos.txt
if ((failed)); then die "$failed supplementary checkouts failed. Rerun init.sh to retry."; fi
printf 'Repositories ready in %s/Data. Run indexer sync to retrieve the web and in-game guides.\n' "$PWD"
