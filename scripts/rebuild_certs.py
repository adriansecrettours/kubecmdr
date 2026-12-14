"""Reconstruct the reviewed CA bundle from Debian's Mozilla source data."""
import base64, hashlib, json, re, tarfile, sys
from pathlib import Path
root = Path(__file__).resolve().parent
proof = json.loads((root/'certs.json').read_text())
with tarfile.open(next((root/'sources').glob('ca-certificates_*.tar.xz'))) as src:
    data = src.extractfile(next(m for m in src if m.name.endswith('/certdata.txt'))).read()
certs = {}
for block in re.findall(b'CKA_VALUE MULTILINE_OCTAL(.*?)END', data, re.S):
    der = bytes(int(v,8) for v in re.findall(rb'\\([0-7]{3})',block))
    certs[hashlib.sha256(der).hexdigest()] = der
out = bytearray()
for key in proof['certificates']:
    payload = base64.b64encode(certs[key])
    out.extend(b'-----BEGIN CERTIFICATE-----\n')
    for i in range(0,len(payload),64):
        out.extend(payload[i:i+64]+b'\n')
    out.extend(b'-----END CERTIFICATE-----\n')
if len(proof['certificates']) != 148 or hashlib.sha256(out).hexdigest() != proof['bundle']:
    raise ValueError('CA bundle mismatch')
sys.stdout.buffer.write(out)
