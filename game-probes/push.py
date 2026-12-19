#!/usr/bin/env python3
"""Phénix game-probe (Python 3, bibliothèque standard uniquement).

    PHX_URL=https://status.exemple.fr PHX_TOKEN=phx_pr_... GAME=minecraft PORT=25565 python3 push.py

GAME = minecraft (Server List Ping) | source (A2S_INFO : CS2, Rust, ARK, Garry's Mod...) | tcp | none
"""
import json, os, socket, struct, sys, time, urllib.parse, urllib.request

def load_env():
    p = os.path.join(os.path.dirname(os.path.abspath(__file__)), "push.env")
    if os.path.exists(p):
        for line in open(p, encoding="utf-8"):
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip().strip("'\""))

load_env()
URL = os.environ.get("PHX_URL", "").rstrip("/")
TOKEN = os.environ.get("PHX_TOKEN")
INTERVAL = max(10, int(os.environ.get("INTERVAL", "30")))
HOST = os.environ.get("HOST", "127.0.0.1")
GAME = os.environ.get("GAME", "tcp").lower()
PORT = int(os.environ.get("PORT", "0") or 0) or {"minecraft": 25565, "source": 27015}.get(GAME, 0)
INFO = os.environ.get("INFO", "")
if not URL or not TOKEN:
    sys.exit("PHX_URL et PHX_TOKEN sont requis")

def varint(n):
    out = b""
    while True:
        b = n & 0x7F
        n >>= 7
        out += bytes([b | (0x80 if n else 0)])
        if not n:
            return out

def read_varint(sock):
    n = shift = 0
    while True:
        b = sock.recv(1)
        if not b:
            raise OSError("connexion fermée")
        n |= (b[0] & 0x7F) << shift
        shift += 7
        if not b[0] & 0x80:
            return n

def minecraft():
    t0 = time.monotonic()
    with socket.create_connection((HOST, PORT), timeout=5) as s:
        h = HOST.encode()
        data = varint(0) + varint(767) + varint(len(h)) + h + struct.pack(">H", PORT) + varint(1)
        s.sendall(varint(len(data)) + data + b"\x01\x00")
        length = read_varint(s)
        buf = b""
        while len(buf) < length:
            chunk = s.recv(length - len(buf))
            if not chunk:
                break
            buf += chunk
    i = 0
    while buf[i] & 0x80:  # packet id varint
        i += 1
    i += 1
    n = shift = 0
    while True:  # string length varint
        b = buf[i]; i += 1
        n |= (b & 0x7F) << shift; shift += 7
        if not b & 0x80:
            break
    info = json.loads(buf[i:i + n].decode("utf-8"))
    pl = info.get("players", {})
    return "up", (info.get("version") or {}).get("name", "Minecraft"), int((time.monotonic() - t0) * 1000), pl.get("online"), pl.get("max")

def source():
    req = b"\xff\xff\xff\xffTSource Engine Query\x00"
    t0 = time.monotonic()
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.settimeout(5)
        s.sendto(req, (HOST, PORT))
        m, _ = s.recvfrom(4096)
        if m[4] == 0x41:  # challenge
            s.sendto(req + m[5:9], (HOST, PORT))
            m, _ = s.recvfrom(4096)
    if m[4] != 0x49:
        return "down", "réponse A2S inattendue", None, None, None
    i = 6
    parts = []
    for _ in range(4):  # name, map, folder, game
        e = m.index(b"\x00", i); parts.append(m[i:e].decode("utf-8", "replace")); i = e + 1
    i += 2  # app id
    return "up", f"{parts[0]} · {parts[1]}", int((time.monotonic() - t0) * 1000), m[i], m[i + 1]

def check():
    """Retourne (status, msg, ping, joueurs, max)."""
    if GAME == "none" or not PORT:
        return "up", "en vie", None, None, None
    try:
        if GAME == "minecraft":
            return minecraft()
        if GAME == "source":
            return source()
        t0 = time.monotonic()
        with socket.create_connection((HOST, PORT), timeout=5):
            return "up", f"port {PORT} ouvert", int((time.monotonic() - t0) * 1000), None, None
    except (OSError, ValueError, IndexError) as e:
        return "down", str(e)[:150] or "pas de réponse", None, None, None

def beat():
    status, msg, ping, players, maxp = check()
    q = {"token": TOKEN, "status": status, "msg": msg}
    if ping is not None: q["ping"] = ping
    if players is not None: q["players"] = players
    if maxp is not None: q["max_players"] = maxp
    if INFO: q["info"] = INFO
    try:
        urllib.request.urlopen(f"{URL}/api/probe/push?{urllib.parse.urlencode(q)}", timeout=10).read()
    except Exception as e:
        print(time.strftime("%H:%M:%S"), "envoi impossible :", e, file=sys.stderr)

print(f"Phénix game-probe · {GAME} {HOST}:{PORT} -> {URL} toutes les {INTERVAL} s")
while True:
    beat()
    time.sleep(INTERVAL)
