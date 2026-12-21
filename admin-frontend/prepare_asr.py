"""Install the local speech runtime and model. No recordings leave the browser."""
from argparse import ArgumentParser
from http.client import HTTPException
from pathlib import Path
from uuid import uuid4
import hashlib
import shutil
import subprocess
import sys
import tarfile
import time
import urllib.request
import zipfile
import zlib

ROOT = Path(__file__).resolve().parent / "static" / "asr"
MODEL = "vosk-model-small-cn-0.22"
# Pin the official model archive and the JS extracted from the npm integrity-
# verified vosk-browser@0.0.8 package. This also verifies offline installs.
MODEL_SHA256 = "3af8b0e7e0f835ae9d414ce5df580237a3cfb08d586c9fbbb0f7ff29ad5b14ba"
RUNTIME_SHA256 = "29504515526e974f4cb053cf08811c4de5fb2a74007c0a5a957db50eaa8d5d0c"
REQUIRED = ("am/final.mdl", "conf/model.conf", "conf/mfcc.conf", "graph/HCLr.fst", "graph/Gr.fst", "ivector/final.ie")


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as src:
        for block in iter(lambda: src.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def ready(root=ROOT):
    try:
        if sha256(root / "vosk.js") != RUNTIME_SHA256:
            return False
        with tarfile.open(root / "cn.tar.gz", "r:gz") as tgz:
            return all(tgz.getmember("model/" + name).size > 0 for name in REQUIRED)
    except (OSError, EOFError, KeyError, tarfile.TarError, zlib.error):
        return False


def download_model(destination):
    """Resume an interrupted model transfer instead of discarding downloaded data."""
    url = f"https://alphacephei.com/vosk/models/{MODEL}.zip"
    for attempt in range(4):
        offset = destination.stat().st_size if destination.exists() else 0
        headers = {"Range": f"bytes={offset}-"} if offset else {}
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=30) as response:
                if response.status == 206:
                    if not response.headers.get("Content-Range", "").startswith(f"bytes {offset}-"):
                        raise ValueError("Speech archive returned the wrong byte range")
                else:
                    offset = 0
                size = response.headers.get("Content-Length")
                with destination.open("ab" if offset else "wb") as out:
                    while True:
                        chunk = response.read1(128 * 1024)
                        if not chunk:
                            break
                        out.write(chunk)
                if size and destination.stat().st_size != offset + int(size):
                    raise OSError("Incomplete speech model download")
                return
        except (OSError, HTTPException):
            if attempt == 3:
                raise
            print("Speech download interrupted, retrying...")
            time.sleep(attempt + 1)


def assemble_local():
    script = ROOT.parents[1] / "assemble-asr.mjs"
    if (script.parent / "asr-model" / "cn.tar.gz.part0").is_file() and shutil.which("node"):
        subprocess.run(["node", str(script)], check=True)


def prepare(model_zip=None):
    if model_zip is None:
        assemble_local()
    if ready():
        print("Local Chinese voice model ready.")
        return
    ROOT.mkdir(exist_ok=True, parents=True)
    # Keep incomplete downloads outside Vite's public assets. Inherit the
    # project ACL on Windows, where a 0700 TemporaryDirectory can deny access
    # to a restricted child process.
    work = ROOT.parent.parent / f".asr-{uuid4().hex}"
    work.mkdir()
    try:
        print("Preparing vosk-browser 0.0.8 and the Chinese speech model...")
        if model_zip is None:
            model_zip = work / "model.zip"
            download_model(model_zip)
        if sha256(model_zip) != MODEL_SHA256:
            raise ValueError("Speech model integrity check failed")
        runtime = ROOT / "vosk.js"
        if runtime.is_file() and sha256(runtime) == RUNTIME_SHA256:
            shutil.copyfile(runtime, work / "vosk.js")
        else:
            with urllib.request.urlopen("https://registry.npmjs.org/vosk-browser/-/vosk-browser-0.0.8.tgz", timeout=90) as response:
                (work / "runtime.tgz").write_bytes(response.read())
            with tarfile.open(work / "runtime.tgz") as tgz:
                (work / "vosk.js").write_bytes(tgz.extractfile("package/dist/vosk.js").read())
            if sha256(work / "vosk.js") != RUNTIME_SHA256:
                raise ValueError("Speech runtime integrity check failed")
        with zipfile.ZipFile(model_zip) as src, tarfile.open(work / "cn.tar.gz", "w:gz") as dst:
            directories = set()
            for member in src.infolist():
                if not member.filename.startswith(MODEL + "/") or member.is_dir():
                    continue
                path = member.filename[len(MODEL)+1:]
                if not path or path.startswith("/") or ".." in path.split("/") or chr(92) in path:
                    raise ValueError("Invalid model path")
                parts = ["model", *path.split("/")[:-1]]
                for index in range(1, len(parts) + 1):
                    folder = "/".join(parts[:index])
                    if folder not in directories:
                        directory = tarfile.TarInfo(folder + "/")
                        directory.type = tarfile.DIRTYPE
                        directory.mode = 0o755
                        dst.addfile(directory)
                        directories.add(folder)
                entry = tarfile.TarInfo("model/" + path)
                entry.size = member.file_size
                with src.open(member) as data:
                    dst.addfile(entry, data)
        if not ready(work):
            raise ValueError("Incomplete speech installation")
        for name in ("cn.tar.gz", "vosk.js"):
            (work / name).replace(ROOT / name)
        print("Local Chinese voice model ready.")
    finally:
        shutil.rmtree(work)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--model-zip", type=Path, help=f"Use a previously downloaded {MODEL}.zip")
    args = parser.parse_args()
    try:
        prepare(args.model_zip)
    except (OSError, HTTPException, EOFError, KeyError, ValueError, tarfile.TarError, zipfile.BadZipFile) as error:
        print(f"Voice installation failed: {error}", file=sys.stderr)
        print(f"To use a local model archive, run python prepare_asr.py --model-zip {MODEL}.zip", file=sys.stderr)
        sys.exit(1)
