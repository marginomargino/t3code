#!/usr/bin/env python3
"""Proves every fork/* feature still works where the user meets it.

Run from a worktree that has fork/main checked out:
    git show fork-meta:fork-guards.py > /tmp/fork-guards.py && python3 /tmp/fork-guards.py [fork/NN-name ...]

The guard tests live on fork-meta under guards/files/<repo path>, so rebasing the feature
branches never touches them. They are copied into the tree, run and removed again.
guards/manifest.json maps each branch to its tests, or to the reason it has none.
Exit 0: all green. Exit 1: a feature is lost, a listed test is gone, or a branch has no entry.
"""

import io
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile

REF = "refs/heads/fork-meta"
# Browser guards time out at the default 15 s while other builds load the machine.
LIMITS = ["--testTimeout", "60000", "--hookTimeout", "60000", "--maxWorkers", "2"]


def git(*args):
    return subprocess.run(["git", *args], check=True, capture_output=True).stdout


def run_tests(vp, root, paths, log):
    """Returns the paths that failed. A path with no result (it never loaded) counts as failed."""
    with tempfile.NamedTemporaryFile(suffix=".json") as report:
        command = [vp, "test", "run", *paths, *LIMITS]
        command += ["--reporter=default", "--reporter=json", f"--outputFile.json={report.name}"]
        subprocess.run(command, cwd=root, stdout=log, stderr=subprocess.STDOUT)
        try:
            results = json.load(open(report.name))["testResults"]
        except (ValueError, KeyError):
            return list(paths)
    passed = {
        os.path.relpath(os.path.realpath(result["name"]), root)
        for result in results
        if result["status"] == "passed"
        and any(test["status"] == "passed" for test in result["assertionResults"])
    }
    return [path for path in paths if path not in passed]


def main():
    root = os.path.realpath(git("rev-parse", "--show-toplevel").decode().strip())
    vp = shutil.which("vp") or os.path.expanduser("~/.local/share/vite-plus/bin/vp")
    manifest = json.loads(git("show", f"{REF}:guards/manifest.json"))
    branches = [
        ref
        for ref in git("for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/fork/").decode().split()
        if ref != "fork/main"
    ]
    problems = [
        f"{branch}: no entry in guards/manifest.json; add a guard test or the reason it needs none"
        for branch in branches
        if not manifest.get(branch)
    ]
    for branch in sorted(set(manifest) - set(branches)):
        print(f"note: {branch} is gone; drop its guards from fork-meta")
    wanted = sys.argv[1:] or branches
    tests = {
        branch: manifest[branch]
        for branch in wanted
        if isinstance(manifest.get(branch), list) and branch in branches
    }

    archive = tarfile.open(fileobj=io.BytesIO(git("archive", REF, "guards/files")))
    overlay = {
        member.name.removeprefix("guards/files/"): archive.extractfile(member).read()
        for member in archive.getmembers()
        if member.isfile()
    }
    taken = [path for path in overlay if os.path.lexists(os.path.join(root, path))]
    if taken:
        sys.exit("these guard paths already exist in this tree:\n  " + "\n  ".join(taken))

    log_path = os.path.join(tempfile.gettempdir(), "fork-guards.log")
    failed = []
    made_dirs = []
    try:
        for path, content in overlay.items():
            target = os.path.join(root, path)
            parent = os.path.dirname(target)
            if not os.path.isdir(parent):
                os.makedirs(parent)
                made_dirs.append(parent)
            with open(target, "wb") as file:
                file.write(content)
        paths = sorted({path for listed in tests.values() for path in listed})
        missing = [path for path in paths if not os.path.isfile(os.path.join(root, path))]
        paths = [path for path in paths if path not in missing]
        with open(log_path, "w") as log:
            for group in (
                [path for path in paths if ".browser.test." in path],
                [path for path in paths if ".browser.test." not in path],
            ):
                # After a sync Vite re-bundles its dependencies during the first browser run and
                # reloads the tests under way, so what failed gets a second run together.
                for _ in range(2):
                    group = run_tests(vp, root, group, log) if group else []
                failed += group
            # A loaded machine fails slow tests at random; a lost feature fails alone too.
            if failed:
                print("retrying one at a time:\n  " + "\n  ".join(failed))
                failed = [path for path in failed if run_tests(vp, root, [path], log)]
        failed += missing
    finally:
        for path in overlay:
            if os.path.lexists(os.path.join(root, path)):
                os.remove(os.path.join(root, path))
        for parent in reversed(made_dirs):
            if not os.listdir(parent):
                os.rmdir(parent)

    for branch, listed in tests.items():
        lost = [path for path in listed if path in failed]
        print(f"{'LOST' if lost else 'ok  '} {branch}")
        problems += [
            f"{branch}: {path}{' no longer exists' if path in missing else ''}" for path in lost
        ]
    print(f"log: {log_path}")
    if problems:
        print("fork guards FAILED; do not publish:\n  " + "\n  ".join(problems), file=sys.stderr)
        sys.exit(1)
    print(f"fork guards passed for {len(tests)} branches")


main()
