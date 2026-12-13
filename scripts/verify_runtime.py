"""Verify a single-platform Docker save archive without extracting files."""
import gzip
import hashlib
import io
import json
from pathlib import Path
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
        return digest(layer.extractfile(item).read())

def check_files(raw, required, seen):
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as layer:
        for item in layer:
            name = item.name.removeprefix("./").lstrip("/")
            if name in required:
                require(item.isfile() and name not in seen, "unexpected Debian file")
                require(hashlib.sha256(layer.extractfile(item).read()).hexdigest() == required[name],
                        "Debian file mismatch: " + name)
                seen.add(name)

def verify(path, expected, image_id):
    with tarfile.open(path, mode="r:") as saved:
        names = saved.getnames()
        require(len(names) == len(set(names)), "duplicate archive entries")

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
        require(ids[:-1] == pinned["diffIDs"] and len(ids) == len(manifest["Layers"]),
                "unexpected base layers")
        limit = 128 * 1024 * 1024
        required = expected["files"]
        seen = set()
        for file, identity in zip(manifest["Layers"], ids):
            raw = get(file, limit)
            if raw[:2] == b"\x1f\x8b":
                with gzip.GzipFile(fileobj=io.BytesIO(raw)) as stream:
                    raw = stream.read(limit + 1)
            require(len(raw) <= limit and digest(raw) == identity, "layer hash mismatch")
            if file != manifest["Layers"][-1]:
                check_files(raw, required, seen)
        require(seen == set(required), "missing Debian files")
        saved.fileobj.seek(0)
        archive = hashlib.file_digest(saved.fileobj, "sha256").hexdigest()
        return dict(image=image_id, archiveSHA256=archive, architecture=arch, index=expected["index"],
                    manifest=pinned["manifest"], applicationLayer=ids[-1], binary=inspect_app(raw))

if __name__ == "__main__":
    pins = json.loads((Path(__file__).resolve().parents[1] / "policy/runtime.json").read_bytes())
    records = json.loads((Path(__file__).resolve().parents[1] / "policy/debian-files.json").read_bytes())
    require(len(records) == 50, "incomplete Debian file list")
    pins["files"] = {name: entry["sha256"] for name, entry in records.items()}
    pins["files"]["etc/ssl/certs/ca-certificates.crt"] = pins["caBundle"]
    print(json.dumps(verify(sys.argv[1], pins, sys.argv[2]), indent=2))
