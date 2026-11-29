"""Read files out of PyPI wheels (zip) with HTTP range requests, without downloading or installing them.

Nothing here imports or executes downloaded code: members come back as bytes/str for text/AST parsing only.
"""
import json, struct, zlib, urllib.request

UA = {"User-Agent": "battallion-scraper"}


def _get(url, start=None, end=None):
    h = dict(UA)
    if start is not None:
        h["Range"] = f"bytes={start}-{'' if end is None else end}"
    with urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=120) as r:
        return r.read()


def release_files(pkg: str, version: str | None = None) -> list:
    """PyPI JSON file entries (filename, url, size, upload_time...) for pkg[==version]."""
    u = f"https://pypi.org/pypi/{pkg}/{version}/json" if version else f"https://pypi.org/pypi/{pkg}/json"
    return json.loads(_get(u))["urls"]


def releases(pkg: str) -> dict:
    return json.loads(_get(f"https://pypi.org/pypi/{pkg}/json"))["releases"]


def pick_wheel(files: list, prefer=("manylinux", "x86_64", "cp313")) -> dict:
    whl = [f for f in files if f["filename"].endswith(".whl")]
    whl.sort(key=lambda f: -sum(p in f["filename"] for p in prefer))
    return whl[0]


class RemoteZip:
    """Central-directory listing + per-member reads of a remote zip via Range requests."""

    def __init__(self, url: str, size: int):
        self.url, self.size = url, size
        tail = _get(url, max(0, size - 65536))
        i = tail.rfind(b"PK\x05\x06")
        cd_size, cd_off = struct.unpack("<II", tail[i + 12:i + 20])
        cd = _get(url, cd_off, cd_off + cd_size - 1)
        self.entries = {}
        p = 0
        while p < len(cd) and cd[p:p + 4] == b"PK\x01\x02":
            method, = struct.unpack("<H", cd[p + 10:p + 12])
            csize, usize = struct.unpack("<II", cd[p + 20:p + 28])
            n, e, c = struct.unpack("<HHH", cd[p + 28:p + 34])
            off, = struct.unpack("<I", cd[p + 42:p + 46])
            name = cd[p + 46:p + 46 + n].decode("utf-8", "replace")
            self.entries[name] = (method, csize, usize, off)
            p += 46 + n + e + c

    def names(self) -> list:
        return list(self.entries)

    def read(self, name: str) -> bytes:
        method, csize, usize, off = self.entries[name]
        head = _get(self.url, off, off + 29)
        n, e = struct.unpack("<HH", head[26:30])
        start = off + 30 + n + e
        data = _get(self.url, start, start + csize - 1) if csize else b""
        if method == 0:
            return data
        if method == 8:
            return zlib.decompressobj(-15).decompress(data)
        raise ValueError(f"unsupported zip method {method} for {name}")

    def text(self, name: str) -> str:
        return self.read(name).decode("utf-8", "replace")


def wheel(pkg: str, version: str | None = None, prefer=("manylinux", "x86_64", "cp313")):
    """(RemoteZip, file entry) for the best-matching wheel of pkg[==version]."""
    f = pick_wheel(release_files(pkg, version), prefer)
    return RemoteZip(f["url"], f["size"]), f
