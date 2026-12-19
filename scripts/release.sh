#!/usr/bin/env bash
# Publie une release de Phénix Monitoring sur GitHub.
#
#   scripts/release.sh            publie la version de panel/package.json
#   scripts/release.sh patch      1.0.0 -> 1.0.1, puis publie
#   scripts/release.sh minor      1.0.0 -> 1.1.0
#   scripts/release.sh major      1.0.0 -> 2.0.0
#   scripts/release.sh 1.4.0      version explicite (1.4.0-rc.1 = pré-version)
#   ajoutez -y pour passer la confirmation
#
# Le script vérifie l'arbre de travail, commite le changement de version,
# crée le tag vX.Y.Z et le pousse. Le workflow GitHub Actions
# (.github/workflows/release.yml) construit alors l'image Docker, la publie
# sur ghcr.io et crée la release avec ses notes.
set -euo pipefail

cd "$(dirname "$0")/.."

bump=""
yes=false
for arg in "$@"; do
  case "$arg" in
    -y | --yes) yes=true ;;
    -h | --help) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    patch | minor | major) bump="$arg" ;;
    v[0-9]*.[0-9]*.[0-9]*) bump="${arg#v}" ;;
    [0-9]*.[0-9]*.[0-9]*) bump="$arg" ;;
    *) echo "argument inconnu : $arg (voir --help)" >&2; exit 2 ;;
  esac
done

die() { echo "✗ $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "$1 est requis"; }
need git
need node
need npm

branch="$(git rev-parse --abbrev-ref HEAD)"
[ "$branch" = "main" ] || [ "$branch" = "master" ] || die "les releases se font depuis main (branche actuelle : $branch)"
[ -z "$(git status --porcelain)" ] || die "l'arbre de travail a des modifications non commitées : commitez-les ou mettez-les de côté (stash)"

echo "→ récupération d'origin…"
git fetch --quiet --tags origin
if git rev-parse --verify --quiet "origin/$branch" >/dev/null; then
  [ "$(git rev-list --count "HEAD..origin/$branch")" = "0" ] || die "origin/$branch a des commits que vous n'avez pas : faites un pull d'abord"
fi

current="$(node -p "require('./panel/package.json').version")"
version="$current"
if [ -n "$bump" ]; then
  version="$(node -e '
    const [cur, b] = process.argv.slice(1)
    const m = /^(\d+)\.(\d+)\.(\d+)/.exec(cur)
    if (!m) process.exit(1)
    let [ma, mi, pa] = m.slice(1).map(Number)
    if (b === "major") console.log(`${ma + 1}.0.0`)
    else if (b === "minor") console.log(`${ma}.${mi + 1}.0`)
    else if (b === "patch") console.log(`${ma}.${mi}.${pa + 1}`)
    else console.log(b)
  ' "$current" "$bump")" || die "impossible de calculer la version suivante à partir de $current"
fi
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || die "version invalide : $version"
tag="v$version"

git rev-parse --verify --quiet "refs/tags/$tag" >/dev/null && die "le tag $tag existe déjà (changez de version : patch, minor ou major)"
git ls-remote --exit-code --tags origin "refs/tags/$tag" >/dev/null 2>&1 && die "le tag $tag existe déjà sur GitHub"

last="$(git describe --tags --abbrev=0 --match 'v[0-9]*' 2>/dev/null || true)"
echo
echo "  version   : $current → $version"
echo "  tag       : $tag (branche $branch)"
if [[ "$version" == *-* ]]; then
  echo "  type      : pré-version (pas de tag Docker latest)"
fi
if [ -n "$last" ]; then
  echo "  commits depuis $last :"
  git log --oneline "$last..HEAD" | sed 's/^/    /' | head -30
else
  echo "  première release"
fi
echo

if ! $yes; then
  read -r -p "Publier Phénix Monitoring $version sur GitHub ? [o/N] " answer
  case "$answer" in o | O | oui | y | Y | yes) ;; *) echo "annulé"; exit 1 ;; esac
fi

if [ "$version" != "$current" ]; then
  echo "→ passage de panel/package.json en $version"
  (cd panel && npm version "$version" --no-git-tag-version --allow-same-version >/dev/null)
  git add panel/package.json panel/package-lock.json
  git commit --quiet -m "Version $version"
fi

git tag -a "$tag" -m "Phénix Monitoring $version"
echo "→ push de $branch et $tag"
git push --quiet origin "$branch"
git push --quiet origin "$tag"

repo="$(git remote get-url origin | sed -E 's#(git@github.com:|https://github.com/)##; s#\.git$##')"
image="ghcr.io/$(echo "$repo" | tr '[:upper:]' '[:lower:]')"
echo
echo "✓ $tag poussé. GitHub Actions construit et publie maintenant la release :"
echo "    https://github.com/$repo/actions/workflows/release.yml"
echo "    https://github.com/$repo/releases/tag/$tag (une fois le workflow terminé)"
echo "    image : $image:$version"
