"""Prepare and grade the paired file-tool benchmark (Python 3.11+)."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import urllib.request
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "artifacts/benchmarks/freezegun-582"
REVISION = "2bb47113a5f9f290d26630c92732e58f49557179"
ARCHIVE_SHA256 = "2f9621c8d94720540344359a2278e955b4eef39475b830706a2809bce77f425e"
IMAGE = "incremental-compaction/freezegun-tools:v1"
GRADER = Path(__file__).with_name("test_freezegun_regression.py")


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2) + "\n")


def prepare():
    url = "https://codeload.github.com/spulec/freezegun/tar.gz/" + REVISION
    with urllib.request.urlopen(url, timeout=60) as response:
        data = response.read()
    if hashlib.sha256(data).hexdigest() != ARCHIVE_SHA256:
        raise ValueError("Public source archive checksum mismatch")
    SOURCE.mkdir(parents=True, exist_ok=True)
    temporary = SOURCE / "repo.preparing"
    if temporary.exists():
        shutil.rmtree(temporary)
    temporary.mkdir()
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        for member in archive.getmembers():
            parts = Path(member.name).parts[1:]
            if not parts:
                continue
            if ".." in parts or not (member.isfile() or member.isdir()):
                raise ValueError("Unsupported archive member")
            member.name = str(Path(*parts))
            archive.extract(member, temporary, filter="data")
    repo = SOURCE / "repo"
    if repo.exists():
        shutil.rmtree(repo)
    temporary.rename(repo)
    write_json(SOURCE / "source.json", {
        "repository": "https://github.com/spulec/freezegun", "revision": REVISION,
        "archive_url": url, "archive_sha256": ARCHIVE_SHA256,
    })
    print(repo)


def junit_counts(path):
    suites = ET.parse(path).getroot()
    cases = suites.findall(".//testcase")
    return {"tests": len(cases),
            "failures": sum(c.find("failure") is not None for c in cases),
            "errors": sum(c.find("error") is not None for c in cases),
            "skipped": sum(c.find("skipped") is not None for c in cases)}


def grade(workspace, output, image):
    output.mkdir(parents=True, exist_ok=True)
    image_id = subprocess.check_output(
        ["docker", "image", "inspect", "--format", "{{.Id}}", image], text=True).strip()
    checks = {}
    for name, target in [("regression", "/grader/test_regression.py"),
                         ("upstream", "/grader/upstream/tests")]:
        command = ["docker", "run", "--rm", "--network", "none", "--read-only",
                   "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
                   "--user", f"{os.getuid()}:{os.getgid()}",
                   "--tmpfs", "/tmp:rw,mode=1777", "--workdir", "/workspace",
                   "--env", "PYTHONPATH=/workspace", "--env", "PYTHONDONTWRITEBYTECODE=1",
                   "--volume", f"{workspace.resolve()}:/workspace:ro",
                   "--volume", f"{output.resolve()}:/output",
                   "--volume", f"{GRADER}:/grader/test_regression.py:ro",
                   "--volume", f"{SOURCE / 'repo/tests'}:/grader/upstream/tests:ro",
                   "--entrypoint", "python", image_id, "-m", "pytest", "-q",
                   "-p", "no:cacheprovider", "--import-mode=prepend", target,
                   f"--junitxml=/output/{name}.xml"]
        result = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                text=True, timeout=180, check=False)
        (output / f"{name}.log").write_text(result.stdout)
        checks[name] = {"exit_code": result.returncode,
                        **junit_counts(output / f"{name}.xml")}
    evaluation = {"resolved": all(c["exit_code"] == 0 for c in checks.values()),
                  "evaluator": "freezegun-tools/v1",
                  "scope": "Six held-out reproducer cases and pinned upstream tests; optional maya tests skip. Not an official SWE-bench score.",
                  "source_revision": REVISION, "image_id": image_id,
                  "grader_sha256": hashlib.sha256(GRADER.read_bytes()).hexdigest(),
                  "checks": checks}
    write_json(output / "result.json", evaluation)
    return evaluation


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["prepare", "baseline", "grade"])
    parser.add_argument("batch", nargs="?", type=Path)
    parser.add_argument("--image", default=IMAGE)
    args = parser.parse_args()
    if args.action == "prepare":
        prepare()
    elif args.action == "baseline":
        result = grade(SOURCE / "repo", SOURCE / "baseline", args.image)
        expected = result["checks"]["regression"]
        if expected != {"exit_code": 1, "tests": 6, "failures": 4, "errors": 0, "skipped": 0}:
            raise ValueError("Baseline did not reproduce the expected keyword failures")
        if result["checks"]["upstream"]["exit_code"] != 0:
            raise ValueError("Baseline upstream tests failed; inspect baseline logs")
        print(json.dumps(result["checks"]))
    else:
        if not args.batch:
            parser.error("grade requires the batch directory")
        batch = args.batch.resolve()
        manifest = json.loads((batch / "manifest.json").read_text())
        for record in manifest["tasks"]:
            output = (batch / record["manifest"]).parent
            workspace = output.parent / "workspace"
            result = grade(workspace, output / "evaluation", args.image)
            write_json(output / "evaluation.json", result)
            print(record["condition_id"], json.dumps(result["checks"]))


if __name__ == "__main__":
    main()
