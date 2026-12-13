"""Small in-memory Docker fixtures, independent of the Docker daemon."""
import io
import json
from pathlib import Path
import struct
import sys
import tarfile
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from verify_runtime import check_server, digest, root_digest, root_entries, verify


def archive(entries):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w") as tar:
        for name, body in entries:
            item = tarfile.TarInfo(name)
            item.size = len(body)
            tar.addfile(item, io.BytesIO(body))
    return data.getvalue()


def executable(machine=62, dynamic=False):
    data = bytearray(192)
    data[:7] = b"\x7fELF\x02\x01\x01"
    struct.pack_into("<HH", data, 16, 2, machine)
    struct.pack_into("<Q", data, 32, 64)
    struct.pack_into("<HH", data, 54, 56, 2 if dynamic else 1)
    struct.pack_into("<IIQQQQ", data, 64, 1, 5, 0, 0, 0, 192)
    if dynamic:
        struct.pack_into("<IIQQQQ", data, 120, 2, 4, 176, 0, 0, 16)
        struct.pack_into("<QQ", data, 176, 1, 1)
    return bytes(data)


class RuntimeTests(unittest.TestCase):
    def test_native_server(self):
        check_server(executable(machine=183), "arm64")
        for invalid in (executable(machine=183), executable(dynamic=True), b"malformed"):
            with self.assertRaises(ValueError):
                check_server(invalid, "amd64")

    def test_filtered_root(self):
        for entries in [[("etc/mime.types", b"table")],
                        [("var/lib/dpkg/status.d/media-types", b"metadata")],
                        [("a", b"ok"), ("a", b"changed")]]:
            with self.assertRaises(ValueError):
                root_entries(archive(entries))
        self.assertNotEqual(root_digest(root_entries(archive([("a", b"ok")]))),
                            root_digest(root_entries(archive([("a", b"changed")]))))

    def test_layers(self):
        base = archive([("etc/base", b"reviewed")])
        app = ("kubecmdr-server", executable())
        pins = {"files": {"etc/base": digest(b"reviewed")[7:]}, "index": "pinned", "platforms": {"amd64": {
            "manifest": "reviewed", "filteredRoot": root_digest(root_entries(base))}},
            "excludedLayer": {"blob": "sha256:excluded", "diffID": digest(b"excluded")}}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "image.tar"

            def fixture(entries, first=base, extra=(), workdir=None):
                last = archive(entries)
                middle = [] if workdir is None else [("workdir", workdir)]
                layers = [("base", first), *middle, ("app", last)]
                config = json.dumps({"os": "linux", "architecture": "amd64",
                    "config": {"User": "65532:65532", "WorkingDir": "/home/nonroot",
                               "Env": ["SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt"]},
                    "rootfs": {"diff_ids": [digest(b) for _, b in layers]}}).encode()
                record = {"Config": "config", "Layers": [k for k, _ in layers]}
                path.write_bytes(archive([
                    ("manifest.json", json.dumps([record]).encode()),
                    ("config", config), *layers, *extra]))
                return digest(config)

            identity = fixture([app])
            output = Path(tmp) / "verified-server"
            self.assertEqual(verify(path, pins, identity, output)["binary"], digest(app[1]))
            self.assertEqual(output.read_bytes(), app[1])
            self.assertEqual(verify(path, pins, identity)["archiveSHA256"], digest(path.read_bytes())[7:])
            identity = fixture([app], workdir=bytes(1024))
            proof = verify(path, pins, identity)
            self.assertEqual(proof["applicationLayer"], digest(archive([app])))
            for bad in (bytes(512), bytes(1023) + b"x", archive([("etc/mime.types", b"extra")])):
                with self.assertRaises(ValueError):
                    verify(path, pins, fixture([app], workdir=bad))
            identity = fixture([app])
            for path_name in ("etc/base", "etc/missing"):
                with self.assertRaises(ValueError):
                    verify(path, dict(pins, files={path_name: "wrong"}), identity)
            with self.assertRaises(ValueError):
                verify(path, pins, digest(b"wrong image"))
            with self.assertRaises(ValueError):
                verify(path, pins, fixture([app], archive([("etc/base", b"changed")])))
            with self.assertRaises(ValueError):
                verify(path, pins, fixture([app], extra=[("blobs/sha256/excluded", b"retained")]))
            for entry in ("etc/passwd", "etc/.wh.services", "kubecmdr-server"):
                with self.assertRaises(ValueError):
                    verify(path, pins, fixture([app, (entry, b"extra")]))


if __name__ == "__main__":
    unittest.main()
