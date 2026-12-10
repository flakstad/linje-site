#!/usr/bin/env python3
"""Run the rendered guide commands against a disposable Linje runtime, without SMTP or production credentials."""

import argparse
import atexit
import email.utils
import hashlib
import http.server
import json
import os
import selectors
import signal
import socket
import sqlite3
import subprocess
import tempfile
import threading
import urllib.request
from email.mime.application import MIMEApplication
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from html.parser import HTMLParser
from pathlib import Path

site = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(
    description="Follow rendered guides against an isolated real Linje engine. Requires Node 24, Clojure, curl and unzip."
)
parser.add_argument("--linje-source", type=Path, required=True)
parser.add_argument("--language", choices=["nb", "en"], default="nb")
args = parser.parse_args()
source = args.linje_source.resolve()
workspace = tempfile.TemporaryDirectory(prefix="linje-guide-integration-")
atexit.register(workspace.cleanup)
root = Path(workspace.name)
reader = root / "reader"
reader.mkdir()
project = "guide-test-project-token"
admin = "guide-test-admin-token"
server = None
base_env = {
    k: v
    for k, v in os.environ.items()
    if not k.startswith(("LINJE_", "DEMO_"))
    and k not in ["DB_PATH", "PORT", "NODE_OPTIONS"]
}
base_env["LINJE_PROJECT_TOKEN"] = project


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


# Fail without disturbing any receiver already occupying the guide's documented port.
with socket.socket() as probe:
    probe.bind(("127.0.0.1", 3000))
api_port = free_port()
api = f"http://127.0.0.1:{api_port}"
deps = (source / "deps.edn").read_text()
expected = ':paths ["src" "resources"]'
if expected not in deps:
    raise SystemExit(
        "Linje deps.edn layout changed; update the isolated test classpath."
    )
paths = ":paths " + json.dumps([str(source / "src"), str(source / "resources")])
(root / "deps.edn").write_text(deps.replace(expected, paths, 1))
(root / "engine.clj").write_text((site / "scripts/guide-test-engine.clj").read_text())
engine_env = {**base_env, "GUIDE_TEST_DIR": str(root), "GUIDE_TEST_PORT": str(api_port)}
engine = subprocess.Popen(
    ["clojure", "-M", str(root / "engine.clj")],
    cwd=root,
    env=engine_env,
    stdout=subprocess.PIPE,
    stderr=subprocess.PIPE,
    text=True,
    start_new_session=True,
)


def stop_engine():
    if engine.poll() is None:
        os.killpg(engine.pid, signal.SIGTERM)
    engine.communicate(timeout=10)


atexit.register(stop_engine)
selector = selectors.DefaultSelector()
selector.register(engine.stdout, selectors.EVENT_READ)
if not selector.select(60):
    raise SystemExit("Local Linje engine did not start within 60 seconds.")
line = engine.stdout.readline()
selector.close()
if "Guide verification engine listening" not in line:
    raise SystemExit(
        "Local Linje engine failed to start: " + line + engine.stderr.read()
    )
print("Started isolated Linje engine; outbound transport is disabled.", flush=True)


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(site), **kwargs)

    def log_message(self, *args):
        pass


preview = http.server.ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
threading.Thread(target=preview.serve_forever, daemon=True).start()
atexit.register(preview.server_close)
atexit.register(preview.shutdown)
preview_origin = f"http://127.0.0.1:{preview.server_address[1]}"


class Blocks(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.section = ""
        self.pre = False
        self.text = []
        self.blocks = {}
        self.sections = []
        self.feed(path.read_text())

    def handle_starttag(self, tag, attrs):
        if tag == "section":
            self.section = dict(attrs).get("id", "")
            self.sections.append(self.section)
        if tag == "pre":
            self.pre = True
            self.text = []

    def handle_data(self, data):
        if self.pre:
            self.text.append(data)

    def handle_endtag(self, tag):
        if tag == "pre":
            self.pre = False
            self.blocks.setdefault(self.section, []).append("".join(self.text))


guide_root = site / "en" if args.language == "en" else site
a = Blocks(guide_root / "guides/receive-email-nodejs/index.html").blocks
reply_guide = Blocks(guide_root / "guides/reply-to-email-object/index.html")
b = reply_guide.blocks
assert reply_guide.sections.index("acceptance") < reply_guide.sections.index(
    "lifecycle"
), "The reply flow must be tested before its route is disabled."


def run(script, cwd=None):
    p = subprocess.run(
        ["bash", "-e", "-o", "pipefail", "-c", script],
        cwd=cwd or reader / "inbound-replies",
        env=base_env,
        text=True,
        capture_output=True,
        timeout=30,
    )
    if p.returncode:
        raise AssertionError(f"Guide command failed: {p.stderr[:1200]}")
    return p.stdout


def start(command):
    p = subprocess.Popen(
        ["bash", "-c", command],
        cwd=folder,
        env=base_env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
    )
    line = p.stdout.readline()
    if "Listening on http://127.0.0.1:3000" not in line:
        raise AssertionError("Receiver did not start: " + line + p.stderr.read())
    return p


def stop(p):
    if p:
        if p.poll() is None:
            os.killpg(p.pid, signal.SIGTERM)
        p.communicate(timeout=10)


def request(path, method="GET", body=None, token=project, headers=None):
    hs = {"Authorization": "Bearer " + token}
    if isinstance(body, dict):
        body = json.dumps(body).encode()
        hs["Content-Type"] = "application/json"
    if headers:
        hs.update(headers)
    req = urllib.request.Request(api + path, data=body, method=method, headers=hs)
    with urllib.request.urlopen(req, timeout=20) as res:
        return json.load(res)


def rows():
    with sqlite3.connect(folder / "inbound.sqlite") as db:
        return db.execute("select inbound_id,payload from inbound_events").fetchall()


def replies():
    with sqlite3.connect(folder / "inbound.sqlite") as db:
        return db.execute(
            "select inbound_id,order_id,status,text from order_replies"
        ).fetchall()


def inject(
    address,
    text="Here is the delivery note.",
    attachment=b"guide attachment\x00\xff\r\n",
):
    msg = MIMEMultipart()
    msg["From"] = "customer@example.net"
    msg["To"] = address
    msg["Subject"] = "Re: Your order"
    msg["Message-ID"] = email.utils.make_msgid(domain="example.net")
    msg.attach(MIMEText(text, "plain", "utf-8"))
    part = MIMEApplication(attachment)
    part.add_header("Content-Disposition", "attachment", filename="delivery-note.bin")
    msg.attach(part)
    r = request(
        "/v1/inbound",
        "POST",
        msg.as_bytes(),
        admin,
        {
            "Content-Type": "message/rfc822",
            "x-linje-rcpt-to": address,
            "x-linje-mail-from": "customer@example.net",
        },
    )
    return r["inbound"]["id"]


def deliver():
    return request("/v1/inbound/deliver-next", "POST", token=admin)


def payload(inbound_id):
    return json.loads(next(x[1] for x in rows() if x[0] == inbound_id))


def api_commands(script):
    return script.replace("https://api.linje.systems", api).replace(
        "your-project-token", project
    )


try:
    # Follow the rendered first command block. Only the unpublished download's origin changes.
    first, last = a["local"][0].rsplit("\n", 1)
    run(first.replace("https://linje.systems", preview_origin), reader)
    folder = reader / "inbound-replies"
    server = start(last)
    out = run(a["local"][1])
    assert all(
        x in out
        for x in [
            "Attempt 1: 503",
            "Attempt 2: 200 stored",
            "Attempt 3: 200 duplicate",
            "1 stored event(s)",
        ]
    )
    assert len(replies()) == 1
    print(
        "PASS: rendered local setup/simulation/inspection commands, 503 -> stored -> duplicate"
    )
    stop(server)
    server = None

    run(api_commands(a["live"][0]))
    inbox = json.loads((folder / "inbox.json").read_text())["inbox"]
    assert inbox["active"] in [False, 0]
    cfg = folder / ".env"
    cfg.write_text(cfg.read_text().replace("demo-inbox", inbox["id"]))
    server = start(a["live"][1])
    run(
        api_commands(a["live"][2])
        .replace("the-returned-inbox-id", inbox["id"])
        .replace(
            "https://your-public-host.example/linje/inbound",
            "http://127.0.0.1:3000/linje/inbound",
        )
    )
    print(
        "PASS: rendered provision/edit-env/start/activate steps against real local Linje HTTP API"
    )

    original = b"guide attachment\x00\xff\r\n"
    direct_id = inject(inbox["address"], attachment=original)
    assert deliver()["processed"] == 1
    direct = payload(direct_id)
    assert direct["content"]["text"].strip() == "Here is the delivery note."
    assert "route" not in direct
    attachment_id = direct["attachments"][0]["id"]
    assert attachment_id == hashlib.sha256(original).hexdigest()
    assert len(rows()) == 2 and len(replies()) == 1
    print(
        "PASS: real MIME parsing -> Linje HMAC webhook -> unchanged Node receiver -> durable unmatched event"
    )

    # Map ONLY the hardcoded API origin to the isolated local engine, preserving authenticated path and bytes.
    adapter = root / "local-fetch.mjs"
    adapter.write_text(
        """const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const url = new URL(input);
  if (url.origin !== "https://api.linje.systems") throw new Error("Unexpected test origin");
  url.protocol = "http:"; url.host = "LOCAL_ENGINE_HOST";
  return nativeFetch(url, options);
};
""".replace("LOCAL_ENGINE_HOST", f"127.0.0.1:{api_port}")
    )
    command = (
        a["attachments"][0]
        .replace("your-project-token", project)
        .replace("INBOUND_ID", direct_id)
        .replace("ATTACHMENT_ID", attachment_id)
    )
    command = command.replace(
        "node download.mjs", f"node --import {adapter} download.mjs"
    )
    run(command)
    assert (folder / "delivery-note.bin").read_bytes() == original
    print(
        "PASS: rendered attachment CLI -> real project-authenticated API -> byte-for-byte original file"
    )

    stop(server)
    server = None
    server = start(a["live"][1])
    run(api_commands(a["recovery"][0]).replace("the-real-inbound-id", direct_id))
    assert deliver()["processed"] == 1
    assert len(rows()) == 2 and len(replies()) == 1
    print(
        "PASS: rendered inspect-attempts/replay commands after receiver restart preserve row counts"
    )

    run(b["receiver"][0])
    baseline = len(rows())
    reply_baseline = len(replies())
    assert baseline == 3 and reply_baseline == 2
    route_command = api_commands(b["route"][0]).replace(
        "the-returned-inbox-id", inbox["id"]
    )
    run(route_command + '\nprintf %s "$ROUTE_KEY" > retry-key.txt')
    route = json.loads((folder / "route.json").read_text())["reply-route"]
    key = (folder / "retry-key.txt").read_text()
    retry = request(
        "/v1/reply-routes",
        "POST",
        {"inbox-id": inbox["id"], "metadata": {"order-id": "order_82921"}},
        headers={"Idempotency-Key": key},
    )
    assert retry["reply-route"]["address"] == route["address"]
    print(
        "PASS: rendered route creation, opaque address response, and exact idempotent retry"
    )

    route_id = inject(route["address"], attachment=original)
    assert deliver()["processed"] == 1
    routed = payload(route_id)
    assert routed["route"] == {
        "id": route["id"],
        "metadata": {"order-id": "order_82921"},
    }
    assert routed.get("correlation") is None
    assert any(
        x[0] == route_id and x[1] == "order_82921" and x[2] == "pending_review"
        for x in replies()
    )
    run(api_commands(a["recovery"][0]).replace("the-real-inbound-id", route_id))
    deliver()
    assert len(rows()) == baseline + 1 and len(replies()) == reply_baseline + 1
    next_id = inject(route["address"], "A second distinct reply.", original)
    deliver()
    assert (
        next_id != route_id
        and len(rows()) == baseline + 2
        and len(replies()) == reply_baseline + 2
    )
    print(
        "PASS: real per-object reply + attachment, replay without duplicate, then second reply on same order"
    )

    run(api_commands(b["lifecycle"][0]).replace("the-returned-route-id", route["id"]))
    late_id = inject(route["address"])
    deliver()
    assert len(rows()) == baseline + 2 and len(replies()) == reply_baseline + 2
    print(
        "PASS: rendered route disable prevents late reply from reaching the original receiver"
    )
    print(
        "ALL GUIDE INTEGRATION CHECKS PASSED. All APIs/ingestion were isolated local instances; no external email sent."
    )
finally:
    stop(server)
