"""Verify a single-platform Docker save archive without extracting files."""
import gzip
import hashlib
import io
import json
from pathlib import Path
import struct
import sys
import tarfile

def digest(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()

def require(value, message):
    if not value:
        raise ValueError(message)

def inspect_app(raw):
    require(len(raw) % 512 == 0, "truncated application layer")
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as layer:
        item = layer.next()
        require(item and item.name in ("kubecmdr-server", "./kubecmdr-server")
                and item.type in (tarfile.REGTYPE, tarfile.AREGTYPE)
                and item.size > 0 and not item.linkname and not item.sparse,
                "unexpected application file")
        end = layer.offset
        require(layer.next() is None and len(raw) >= end + 1024 and not any(raw[end:]),
                "unexpected overlay data")
        return layer.extractfile(item).read()


def check_server(binary, arch):
    """Require a native little-endian ELF64 server without a loader or needed libraries."""
    require(len(binary) >= 64 and binary[:7] == b"\x7fELF\x02\x01\x01", "invalid ELF")
    kind, machine = struct.unpack_from("<HH", binary, 16)
    require(kind in (2, 3) and machine == {"amd64": 62, "arm64": 183}[arch], "wrong ELF target")
    start, = struct.unpack_from("<Q", binary, 32)
    width, count = struct.unpack_from("<HH", binary, 54)
    require(width == 56 and count and start + width * count <= len(binary), "invalid ELF headers")
    executable = False
    for pos in range(start, start + width * count, width):
        segment, flags, offset, _, _, size = struct.unpack_from("<IIQQQQ", binary, pos)
        require(offset + size <= len(binary), "invalid ELF segment")
        require(segment != 3, "unexpected ELF interpreter")
        if segment == 1 and flags & 1 and size:
            executable = True
        if segment == 2:
            require(size % 16 == 0, "invalid ELF dynamic table")
            for tag, _ in struct.iter_unpack("<QQ", binary[offset:offset + size]):
                require(tag not in (1, 0x7ffffffd, 0x7fffffff), "dynamic server dependency")
    require(executable, "no executable segment")


def root_entries(raw):
    """Fingerprint every path independently of tar ordering, timestamps and compression."""
    entries = {}
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as layer:
        for item in layer:
            name = item.name.removeprefix("./")
            if name == "." and item.isdir():
                continue
            require(name not in entries and all(part not in ("", ".", "..")
                    for part in name.split("/")), "duplicate or invalid root path")
            require(item.type in (tarfile.REGTYPE, tarfile.DIRTYPE, tarfile.SYMTYPE)
                    and not item.sparse and not any("xattr" in k for k in item.pax_headers),
                    "unsupported root entry")
            require("media-types" not in name and name != "etc/mime.types", "excluded package")
            checksum = hashlib.sha256(layer.extractfile(item).read()).hexdigest() if item.isfile() else None
            entries[name] = (item.mode, item.uid, item.gid, item.type.decode(), item.linkname, checksum)
        require(not any(raw[layer.offset:]), "unexpected root trailer")
    return entries


def root_digest(entries):
    return digest(json.dumps(entries, sort_keys=True, separators=(",", ":")).encode())


def verify_parent(path, pins):
    """Reproduce the canonical root from a single-platform OCI save of the parent."""
    with tarfile.open(path, mode="r:") as saved:
        def read_blob(desc):
            data = saved.extractfile("blobs/" + desc["digest"].replace(":", "/")).read()
            require(len(data) == desc["size"] and digest(data) == desc["digest"], "wrong parent blob")
            return data

        desc, = json.load(saved.extractfile("index.json"))["manifests"]
        manifest = json.loads(read_blob(desc))
        config = json.loads(read_blob(manifest["config"]))
        arch = config["architecture"]
        platform = pins["platforms"][arch]
        ids = platform["diffIDs"]
        require(desc["digest"] == platform["manifest"]
                and manifest["config"]["digest"] == platform["config"]
                and config["rootfs"]["diff_ids"] == ids
                and len(ids) == len(manifest["layers"]) == 13, "wrong upstream base")
        excluded = pins["excludedLayer"]
        entries = {}
        for n, (layer, identity) in enumerate(zip(manifest["layers"], ids), 1):
            raw = gzip.decompress(read_blob(layer))
            require(digest(raw) == identity, "parent layer mismatch")
            if n == excluded["position"]:
                require(layer["digest"] == excluded["blob"]
                        and identity == excluded["diffID"], "wrong excluded layer")
                continue
            entries.update(root_entries(raw))
        fingerprint = root_digest(entries)
        require(fingerprint == platform["filteredRoot"], "retained root mismatch")
        return dict(architecture=arch, filteredRoot=fingerprint, entries=len(entries))


def verify(path, expected, image_id, output=None):
    with tarfile.open(path, mode="r:") as saved:
        names = saved.getnames()
        require(len(names) == len(set(names)), "duplicate archive entries")

        omitted = expected["excludedLayer"]
        require("blobs/" + omitted["blob"].replace(":", "/") not in names, "excluded package blob")

        def get(name, limit):
            item = saved.getmember(name)
            require(item.isfile() and item.size <= limit, "invalid archive entry")
            return saved.extractfile(item).read()
        manifests = json.loads(get("manifest.json", 1048576))
        require(len(manifests) == 1, "expected one image")
        manifest = manifests[0]
        config = get(manifest["Config"], 1048576)
        # Docker reports the config digest or, with containerd, the OCI manifest.
        if digest(config) != image_id:
            require("index.json" in names, "wrong image ID")
            require(image_id in [r["digest"] for r in json.loads(get("index.json",1048576))["manifests"]], "wrong image ID")
            doc = get("blobs/" + image_id.replace(":", "/"),1048576)
            require(digest(doc) == image_id, "wrong manifest")
            oci = json.loads(doc)
            require(oci["config"]["digest"] == digest(config), "wrong config")
            require(["blobs/" + r["digest"].replace(":", "/") for r in oci["layers"]] == manifest["Layers"], "wrong layer list")
        spec = json.loads(config)
        arch = spec["architecture"]
        require(spec["os"] == "linux" and arch in expected["platforms"], "unsupported target")
        pinned = expected["platforms"][arch]
        ids = spec["rootfs"]["diff_ids"]
        require(len(ids) == len(manifest["Layers"]) and len(ids) in (2, 3) and omitted["diffID"] not in ids,
                "unexpected base layers")
        settings = spec["config"]
        require(settings["User"] == "65532:65532" and settings["WorkingDir"] == "/home/nonroot"
                and "SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt" in settings["Env"],
                "unexpected runtime settings")
        limit = 128 * 1024 * 1024
        for position, (file, identity) in enumerate(zip(manifest["Layers"], ids)):
            raw = get(file, limit)
            if raw[:2] == b"\x1f\x8b":
                with gzip.GzipFile(fileobj=io.BytesIO(raw)) as stream:
                    raw = stream.read(limit + 1)
            require(len(raw) <= limit and digest(raw) == identity, "layer hash mismatch")
            if position == 0:
                entries = root_entries(raw)
                require(root_digest(entries) == pinned["filteredRoot"], "unexpected filtered root")
                for name, checksum in expected["files"].items():
                    require(name in entries and entries[name][-1] == checksum,
                            "Debian file mismatch: " + name)
            elif position == 1 and len(ids) == 3:
                # BuildKit emits two tar end blocks for the existing WORKDIR.
                # The classic builder omits this layer. Neither may add a file.
                require(raw == bytes(1024), "unexpected WORKDIR layer")
        binary = inspect_app(raw)
        check_server(binary, arch)
        if output:
            with open(output, "xb") as stream:
                stream.write(binary)
        saved.fileobj.seek(0)
        archive = hashlib.file_digest(saved.fileobj, "sha256").hexdigest()
        return dict(image=image_id, archiveSHA256=archive, architecture=arch, index=expected["index"],
                    manifest=pinned["manifest"], filteredRoot=pinned["filteredRoot"],
                    rootLayer=ids[0], applicationLayer=ids[-1], binary=digest(binary))

if __name__ == "__main__":
    pins = json.loads((Path(__file__).resolve().parents[1] / "policy/runtime.json").read_bytes())
    if sys.argv[1] == "--parent":
        print(json.dumps(verify_parent(sys.argv[2], pins), indent=2))
        sys.exit(0)
    records = json.loads((Path(__file__).resolve().parents[1] / "policy/debian-files.json").read_bytes())
    require(len(records) == 50, "incomplete Debian file list")
    pins["files"] = {name: entry["sha256"] for name, entry in records.items()}
    pins["files"]["etc/ssl/certs/ca-certificates.crt"] = pins["caBundle"]
    print(json.dumps(verify(sys.argv[1], pins, *sys.argv[2:]), indent=2))
