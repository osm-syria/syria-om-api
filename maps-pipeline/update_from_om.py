#!/usr/bin/env python3
"""Publishes the newest Organic Maps map data for Syria and its neighbours on our map server, if there is a newer one.

Run weekly (see update-maps.sh and systemd/). Steps:
  1. The newest data version is the "v" of data/countries.json on the Organic Maps master branch (the CDN's own
     data_version.json is not maintained).
  2. If it is newer than what we publish, World.mwm, WorldCoasts.mwm and the maps of COUNTRY_IDS of that version
     are downloaded from the Organic Maps CDN and checked against the size and blake3 hash in its countries.json.
     When the published version lacks a map of the list (the list grew), that version is published again with it;
     the maps it already has are checked, not downloaded again.
  3. They are published as out/maps/<v>/ with a countries.json that lists only them (read by apps up to
     2026.12.31-4) and Organic Maps' full countries-all.json (newer apps download the other maps from the Organic
     Maps servers, so they need the whole list). data_version.json is then
     bumped, and the app offers "Update all" on its next start. The neighbours are optional downloads in the app:
     "Update all" updates only the maps a phone has.
  4. Old version folders are deleted, except the newest KEEP_VERSIONS and those in pinned-versions.txt (the
     versions bundled in shipped APKs: a fresh install downloads its bundled version on the first start).

Safety: a map stores its feature types as positions in data/types.txt, and the app reads them with the list it was
built with (app-types.txt next to this script). Organic Maps keeps positions stable: a new type takes a free
position ("mapswithme" in the list), which an older app reads as a placeholder type and does not show. So a new
version is published when the lists differ only that way (the new types are logged). Any other difference, such as
a position that changed meaning or new positions at the end, means the new version is downloaded but not published,
and the script exits with code 3: publish it after an app update (copy the app's data/types.txt here) or with
--publish-anyway.

Each run (not --dry-run) writes update-status.json next to this script, outside the served folder: the admin panel
shows it, and the API sends the admins a Telegram message when a run failed or did not publish.

Requires Python 3.9+ and the blake3 package (pip install blake3).
Exit codes: 0 published or already up to date, 1 error, 3 downloaded but not published (types differ).
"""
import argparse
import base64
import json
import os
import shutil
import sys
import time
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
WORLD_IDS = ["World", "WorldCoasts"]
# Syria and the neighbouring maps people drive to. Türkiye: only the two regions on the Syrian border, to keep the
# VPS disk small (about 340 MB a version for the neighbours). The app's data/packed_polygons.bin must have the
# borders of exactly these maps, and the server must list them before an APK with those borders is released.
COUNTRY_IDS = ["Syria", "Lebanon", "Jordan", "Iraq_North", "Iraq_South", "Turkey_Mediterranean Region",
               "Turkey_Southeastern Anatolia Region"]
USER_AGENT = "syria-om-maps-updater/1.0"
# A free position in types.txt: the app maps it to its placeholder type (Classificator::GetStubType).
STUB_TYPE = "mapswithme"
STATUS_FILE = os.path.join(HERE, "update-status.json")
# Organic Maps' full list, read by apps that download the maps outside COUNTRY_IDS from the Organic Maps servers.
# Older apps read the pruned countries.json: their downloader would fail on the other maps.
FULL_LIST = "countries-all.json"
# What the last run did, written to STATUS_FILE when it ends.
status = {}


def log(*parts):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), *parts, flush=True)


def fetch(url, timeout=60):
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.read()


def download(url, path, retries=3):
    """Streams url to path (via path.part), retrying from scratch on errors."""
    for attempt in range(1, retries + 1):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(request, timeout=120) as response, open(path + ".part", "wb") as out:
                shutil.copyfileobj(response, out, 1 << 20)
            os.replace(path + ".part", path)
            return
        except OSError as e:
            log(f"download failed ({attempt}/{retries}): {url}: {e}")
            if attempt == retries:
                raise
            time.sleep(30 * attempt)


def blake3_base64(path, num_bytes):
    from blake3 import blake3  # imported here so --help works without it

    h = blake3()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return base64.b64encode(h.digest(length=num_bytes)).decode("ascii")


def published_version(out_dir):
    """Highest data version in out/data_version.json ([{"<min app version>": <data version>}, ...]), or 0."""
    try:
        with open(os.path.join(out_dir, "data_version.json"), encoding="utf-8") as f:
            return max(int(v) for item in json.load(f) for v in item.values())
    except (OSError, ValueError):
        return 0


def published_ids(out_dir):
    """Map ids of the published out/countries.json, or an empty set."""
    try:
        with open(os.path.join(out_dir, "countries.json"), encoding="utf-8") as f:
            return {leaf["id"] for leaf in leaves(json.load(f))}
    except (OSError, ValueError, KeyError):
        return set()


def prune(node, wanted):
    """Copy of the countries tree keeping only the wanted leaves (groups keep affiliations etc.)."""
    if "g" in node:
        children = [c for c in (prune(child, wanted) for child in node["g"]) if c is not None]
        return {**{k: v for k, v in node.items() if k != "g"}, "g": children} if children else None
    return dict(node) if node["id"] in wanted else None


def full_list(upstream, version):
    """Organic Maps' whole countries tree of a version, as published in FULL_LIST."""
    return json.dumps(dict(upstream, v=version), ensure_ascii=False, indent=1)


def leaves(node):
    if "g" in node:
        for child in node["g"]:
            yield from leaves(child)
    else:
        yield node


def write_atomically(path, text):
    with open(path + ".tmp", "w", encoding="utf-8") as f:
        f.write(text)
    os.replace(path + ".tmp", path)


def compare_types(ours, upstream):
    """Compares two types.txt line lists: (types our app does not show, differences it cannot read).

    A leading '*' only marks the main name of a type, which does not change the type an index stands for."""
    ours = [line.strip().lstrip("*") for line in ours if line.strip()]
    upstream = [line.strip().lstrip("*") for line in upstream if line.strip()]
    unknown, conflicts = [], []
    for i, (mine, theirs) in enumerate(zip(ours, upstream)):
        if mine == theirs or theirs == STUB_TYPE:
            # A type removed upstream: new maps no longer use its position.
            continue
        if mine == STUB_TYPE:
            unknown.append(theirs)
        else:
            conflicts.append(f"line {i + 1}: {mine} is now {theirs}")
    # An index past the end of the app's list is an invalid type for it.
    conflicts += [f"line {i + 1}: new {t}" for i, t in enumerate(upstream[len(ours):], start=len(ours))]
    return unknown, conflicts


def check_types(types_url):
    """(types our app does not show, differences it cannot read), or None when app-types.txt is missing."""
    app_types = os.path.join(HERE, "app-types.txt")
    if not os.path.exists(app_types):
        log("WARNING: app-types.txt missing, the map/app type compatibility is not checked")
        return None
    with open(app_types, encoding="utf-8") as f:
        ours = f.read().splitlines()
    return compare_types(ours, fetch(types_url).decode("utf-8").splitlines())


def cleanup(out_dir, keep, current):
    pinned = set()
    pinned_file = os.path.join(HERE, "pinned-versions.txt")
    if os.path.exists(pinned_file):
        with open(pinned_file, encoding="utf-8") as f:
            pinned = {line.split("#")[0].strip() for line in f} - {""}
    maps_dir = os.path.join(out_dir, "maps")
    versions = sorted((d for d in os.listdir(maps_dir) if d.isdigit()), key=int, reverse=True)
    for version in versions[keep:]:
        if version in pinned or int(version) == current:
            continue
        log(f"removing old version {version}")
        shutil.rmtree(os.path.join(maps_dir, version))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", default=os.environ.get("OUT_DIR", os.path.join(HERE, "out")),
                        help="folder served by the map server (default: out/ next to this script)")
    parser.add_argument("--countries", default=os.environ.get("COUNTRIES", ",".join(COUNTRY_IDS)),
                        help="comma separated map ids besides World/WorldCoasts (default: COUNTRY_IDS)")
    parser.add_argument("--cdn", default=os.environ.get("OM_CDN", "https://cdn.organicmaps.app"))
    parser.add_argument("--repo-raw", default=os.environ.get(
        "OM_REPO_RAW", "https://raw.githubusercontent.com/organicmaps/organicmaps/master"))
    parser.add_argument("--version", type=int, help="publish this data version instead of the newest one")
    parser.add_argument("--keep", type=int, default=int(os.environ.get("KEEP_VERSIONS", "4")),
                        help="newest version folders to keep (default: 4)")
    parser.add_argument("--publish-anyway", action="store_true", help="publish even if the type lists differ")
    parser.add_argument("--dry-run", action="store_true", help="only report what would be done")
    args = parser.parse_args()

    out_dir = os.path.abspath(args.out)
    os.makedirs(os.path.join(out_dir, "maps"), exist_ok=True)
    current = published_version(out_dir)
    status.update(publishedVersion=current)
    latest = args.version or int(json.loads(fetch(f"{args.repo_raw}/data/countries.json"))["v"])
    status.update(upstreamVersion=latest)
    log(f"published version {current}, Organic Maps version {latest}")
    wanted = set(WORLD_IDS) | {c.strip() for c in args.countries.split(",") if c.strip()}
    if latest <= current and not args.version:
        missing = wanted - published_ids(out_dir)
        full_path = os.path.join(out_dir, "maps", str(current), FULL_LIST)
        if not missing and not os.path.exists(full_path) and not args.dry_run:
            # Published before FULL_LIST existed.
            write_atomically(full_path, full_list(json.loads(fetch(f"{args.cdn}/maps/{current}/countries.json")),
                                                  current))
            log(f"added {FULL_LIST} to {current}")
        if not missing:
            log("up to date")
            status.update(result="up_to_date")
            return 0
        log(f"version {current} has no {sorted(missing)}: publishing it again with them")
        latest = current
    if args.dry_run:
        log(f"would publish {latest}: {', '.join(sorted(wanted))}")
        return 0

    upstream = json.loads(fetch(f"{args.cdn}/maps/{latest}/countries.json"))
    tree = prune(upstream, wanted)
    found = {leaf["id"] for leaf in leaves(tree)} if tree else set()
    if found != wanted:
        return fail(f"version {latest} has no {sorted(wanted - found)}")

    # Downloaded next to the final folder, so publishing is a rename on the same file system.
    staging = os.path.join(out_dir, "maps", f".staging-{latest}")
    final = os.path.join(out_dir, "maps", str(latest))
    if not os.path.exists(staging) and os.path.isdir(final) and latest != current:
        # Stored by an earlier run that did not publish it (type lists differed): its files are checked, not
        # downloaded again. The version being served is never moved away.
        os.replace(final, staging)
    os.makedirs(staging, exist_ok=True)
    for leaf in leaves(tree):
        path = os.path.join(staging, leaf["id"] + ".mwm")
        stored = os.path.join(final, leaf["id"] + ".mwm")
        if not os.path.exists(path) and os.path.exists(stored):
            # Publishing the served version again: its files are checked below like downloads.
            os.link(stored, path)
        expected_hash = leaf["h"]
        num_bytes = len(base64.b64decode(expected_hash))
        if not (os.path.exists(path) and os.path.getsize(path) == leaf["s"]
                and blake3_base64(path, num_bytes) == expected_hash):
            log(f"downloading {leaf['id']}.mwm ({leaf['s'] / 1e6:.0f} MB)")
            # Türkiye's regions have spaces in their names.
            download(f"{args.cdn}/maps/{latest}/{urllib.parse.quote(leaf['id'])}.mwm", path)
        size = os.path.getsize(path)
        actual_hash = blake3_base64(path, num_bytes)
        if size != leaf["s"] or actual_hash != expected_hash:
            os.remove(path)
            return fail(f"{leaf['id']}.mwm does not match: size {size}/{leaf['s']}, hash {actual_hash}/{expected_hash}")
        log(f"{leaf['id']}.mwm verified")

    tree["v"] = latest
    countries_json = json.dumps(tree, ensure_ascii=False, indent=1)
    write_atomically(os.path.join(staging, "countries.json"), countries_json)
    write_atomically(os.path.join(staging, FULL_LIST), full_list(upstream, latest))
    if os.path.exists(final):
        shutil.rmtree(final)
    os.replace(staging, final)
    log(f"stored {final}")

    types = check_types(f"{args.repo_raw}/data/types.txt")
    unknown, conflicts = types or ([], [])
    if conflicts and not args.publish_anyway:
        message = (f"the Organic Maps type list (data/types.txt) changed in a way our app cannot read: "
                   f"{'; '.join(conflicts[:10])}. Update the app first, copy its data/types.txt to app-types.txt, "
                   f"then run again (or use --publish-anyway).")
        log(f"NOT PUBLISHED: {message}")
        status.update(result="not_published", message=message)
        return 3
    if unknown:
        log(f"new types the current app does not show: {', '.join(unknown)}")
        status.update(newTypes=unknown)

    # The app reads data_version.json first, then maps/<v>/countries.json: bump it last.
    write_atomically(os.path.join(out_dir, "countries.json"), countries_json)
    write_atomically(os.path.join(out_dir, "data_version.json"), json.dumps([{"0": latest}]))
    log(f"PUBLISHED version {latest}")
    status.update(result="published", publishedVersion=latest)
    cleanup(out_dir, args.keep, latest)
    return 0


def fail(message):
    log(f"ERROR: {message}")
    status.update(result="error", message=message)
    return 1


def write_status():
    status["ranAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    try:
        write_atomically(STATUS_FILE, json.dumps(status, ensure_ascii=False, indent=1))
    except OSError as e:
        log(f"WARNING: cannot write {STATUS_FILE}: {e}")


if __name__ == "__main__":
    try:
        code = main()
    except Exception as e:  # noqa: BLE001 - logged for the timer / cron output
        code = fail(f"{type(e).__name__}: {e}")
    if "--dry-run" not in sys.argv[1:] and status.get("result"):
        write_status()
    sys.exit(code)
