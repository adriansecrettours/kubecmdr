"""Small in-memory Docker fixtures, independent of the Docker daemon."""
import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from verify_runtime import digest, verify


def archive(entries):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w") as tar:
        for name, body in entries:
            item = tarfile.TarInfo(name)
            item.size = len(body)
            tar.addfile(item, io.BytesIO(body))
    return data.getvalue()


class RuntimeTests(unittest.TestCase):
    def test_layers(self):
        base = archive([("etc/base", b"reviewed")])
        app = ("kubecmdr-server", b"binary")
        pins = {"files": {"etc/base": digest(b"reviewed")[7:]}, "index": "pinned", "platforms": {"amd64": {
            "manifest": "reviewed", "diffIDs": [digest(base)]}}}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "image.tar"

            def fixture(entries, first=base):
                last = archive(entries)
                config = json.dumps({"os": "linux", "architecture": "amd64",
                    "rootfs": {"diff_ids": [digest(first), digest(last)]}}).encode()
                record = {"Config": "config", "Layers": ["base", "app"]}
                path.write_bytes(archive([
                    ("manifest.json", json.dumps([record]).encode()),
                    ("config", config), ("base", first), ("app", last)]))
                return digest(config)

            identity = fixture([app])
            self.assertEqual(verify(path, pins, identity)["binary"], digest(app[1]))
            self.assertEqual(verify(path, pins, identity)["archiveSHA256"], digest(path.read_bytes())[7:])
            for path_name in ("etc/base", "etc/missing"):
                with self.assertRaises(ValueError):
                    verify(path, dict(pins, files={path_name: "wrong"}), identity)
            with self.assertRaises(ValueError):
                verify(path, pins, digest(b"wrong image"))
            with self.assertRaises(ValueError):
                verify(path, pins, fixture([app], b"changed base"))
            for entry in ("etc/passwd", "etc/.wh.services", "kubecmdr-server"):
                with self.assertRaises(ValueError):
                    verify(path, pins, fixture([app, (entry, b"extra")]))


if __name__ == "__main__":
    unittest.main()
