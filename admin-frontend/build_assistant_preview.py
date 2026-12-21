"""Export the in-memory management demo as one double-clickable HTML file."""
import base64
import json
import platform
import re
import shutil
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

from prepare_asr import ROOT as SPEECH, assemble_local, ready


FRONTEND = Path(__file__).resolve().parent
OUTPUT = FRONTEND.parent / "智慧党建管理后台预览.html"
FILE_TYPES = {
    "vosk.js": "text/javascript",
    "cn.tar.gz": "application/gzip",
    "voice-processor.js": "text/javascript",
    "NOTICE.txt": "text/plain",
}


def bundle(destination: Path):
    modules = FRONTEND / "node_modules"
    if sys.platform == "win32":
        arch = "arm64" if platform.machine().lower() == "arm64" else "x64"
        binary = modules / "@esbuild" / ("win32-" + arch) / "esbuild.exe"
    else:
        binary = modules / ".bin" / "esbuild"
    if not binary.is_file():
        raise SystemExit("Run npm ci in admin-frontend before exporting the preview.")
    # Use fixed local demo settings, never the deployment's .env files.
    env = dict(BASE_URL="./", DEV=True, MODE="preview", VITE_API_BASE_URL="/api/v1")
    subprocess.run([
        str(binary), "assistant-preview.tsx", "--bundle", "--platform=browser",
        "--format=iife", "--jsx=automatic", "--target=es2020", "--minify",
        "--charset=utf8", "--legal-comments=inline", "--loader:.png=dataurl",
        "--loader:.jpg=dataurl", "--loader:.webp=dataurl", "--loader:.svg=dataurl", "--loader:.woff2=dataurl",
        "--define:import.meta.env=" + json.dumps(env, separators=(",", ":")),
        "--outfile=" + str(destination / "app.js"),
    ], cwd=FRONTEND, check=True)


def write_preview(work: Path, output: Path):
    css = (work / "app.css").read_text(encoding="utf-8")
    js = (work / "app.js").read_text(encoding="utf-8")
    # Even a closing tag inside a JS string would end the HTML script element.
    js = re.sub(r"</script", lambda m: r"<\/" + m[0][2:], js, flags=re.I)
    if "</style" in css.lower():
        raise ValueError("Unexpected closing style tag in CSS")
    with output.open("w", encoding="utf-8", newline="\n") as page:
        page.write("""<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="connect-src blob: data:; worker-src blob:; form-action 'none'; object-src 'none'">
<meta name="referrer" content="no-referrer">
<title>数智党校 · 管理后台交互预览</title>
<link rel="icon" href="data:,">
<style>""")
        page.write(css)
        page.write("""</style></head>
<body><div id="root">
<div style="max-width:640px;margin:12vh auto;padding:32px;color:#194870;text-align:center">
<h1>数智党校 · 管理后台</h1>
<p style="margin-top:12px">正在打开本地预览，请稍候。</p>
<noscript>请在启用 JavaScript 的浏览器中打开此文件。</noscript>
</div></div>
""")
        # Non-executing data elements avoid fetching file:// resources. Delay
        # decoding the speech package until a user starts a model check or dictation.
        for name in FILE_TYPES:
            page.write('<script type="application/octet-stream" id="asset-' + name + '">')
            with (SPEECH / name).open("rb") as src:
                for block in iter(lambda: src.read(3 * 256 * 1024), b""):
                    page.write(base64.b64encode(block).decode("ascii"))
            page.write("</script>\n")
        page.write('<script id="speech-assets">\n(() => {\nconst types = ')
        page.write(json.dumps(FILE_TYPES))
        page.write(""";
const urls = new Map();
window.__assistantAsset = name => {
  if (urls.has(name)) return urls.get(name);
  const tag = document.getElementById('asset-' + name);
  if (!tag || !types[name]) throw new Error('预览文件缺少语音资源');
  const source = tag.textContent;
  const parts = [];
  for (let offset = 0; offset < source.length; offset += 262144) {
    const chunk = source.slice(offset, offset + 262144);
    if (typeof Uint8Array.fromBase64 === 'function') {
      parts.push(Uint8Array.fromBase64(chunk));
    } else {
      const raw = atob(chunk), bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      parts.push(bytes);
    }
  }
  const url = URL.createObjectURL(new Blob(parts, {type: types[name]}));
  urls.set(name, url);
  tag.remove();
  return url;
};
})();
</script>
<script id="assistant-app">
""")
        page.write(js)
        page.write("\n</script>\n</body></html>\n")


def main():
    assemble_local()
    if not ready():
        raise SystemExit("Run python prepare_asr.py first to install the Chinese speech resources.")
    work = FRONTEND / (".asr-preview-" + uuid4().hex)
    work.mkdir()
    try:
        bundle(work)
        draft = work / "preview.html"
        write_preview(work, draft)
        draft.replace(OUTPUT)
        print(f"{OUTPUT} ({OUTPUT.stat().st_size:,} bytes)")
    finally:
        shutil.rmtree(work)


if __name__ == "__main__":
    main()
