"""Remove developer home paths from locally built, ad-hoc Intel helpers before distribution.

Prefer prefix maps in new source builds. Refuse unknown string locations or
Developer ID binaries. Original binaries are never edited. Always re-sign.
"""
from pathlib import Path
import hashlib
import re
import subprocess
import struct


def verify_pages(path):
    data = Path(path).read_bytes()
    assert data[:4] == b'\xcf\xfa\xed\xfe'
    commands = struct.unpack_from('<I', data, 16)[0]
    offset = 32
    for _ in range(commands):
        cmd, size = struct.unpack_from('<II', data, offset)
        if cmd == 0x1D:
            start, length = struct.unpack_from('<II', data, offset + 8)
            break
        offset += size
    else:
        raise ValueError('missing Mach-O signature')
    blob = data[start:start + length]
    magic, total, count = struct.unpack_from('>III', blob)
    assert magic == 0xfade0cc0 and total <= length
    slots = dict(struct.unpack_from('>II', blob, 12 + i * 8) for i in range(count))
    cd = blob[slots[0]:]
    magic, size, version, flags, hashes, _, _, pages, end, hash_size, kind, _, shift = struct.unpack_from('>9I4B', cd)
    assert magic == 0xfade0c02 and (flags & 2) and 10 <= shift <= 16
    assert end == start and pages == ((end + (1 << shift) - 1) >> shift)
    assert kind == 2 and hash_size == 32 and size <= len(cd)
    for n in range(pages):
        digest = hashlib.sha256(data[n << shift:min(end, (n + 1) << shift)]).digest()
        if digest != cd[hashes + n * 32:hashes + (n + 1) * 32]:
            raise ValueError('inconsistent signed page')
    return pages


def prepare(src, dest, signer):
    if not __debug__:
        raise RuntimeError('Do not run verification with -O')
    if Path(src).resolve() == Path(dest).resolve():
        raise ValueError('distinct staging path required')
    data = Path(src).read_bytes()
    if b'/Users/' not in data:
        return Path(dest).write_bytes(data)
    verify_pages(src)
    if Path(src).name == 'notchd':
        pattern = rb'/Users/[^/\x00]{1,64}/\.local/share/[-a-zA-Z0-9_./]{1,150}/cargo/registry/'
        base = b'/usr/share/notchshare/build/'
    elif Path(src).name == 'sdl-freerdp':
        pattern = rb'/Users/[^/\x00]{1,64}/\.local/share/[-a-zA-Z0-9_./]{1,150}/prefix'
        base = b'/usr/share/notchshare/freerdp/'
    else:
        raise ValueError('unexpected helper')
    def clean(match):
        suffix = b'/' if match[0].endswith(b'/') else b''
        return base + b'_' * (len(match[0])-len(base)-len(suffix)) + suffix
    updated = re.sub(pattern, clean, data)
    assert len(updated) == len(data) and b'/Users/' not in updated
    dest.write_bytes(updated)
    subprocess.run([str(signer), 'sign', '--binary-identifier', 'io.notchshare.desktop.'+dest.name, str(dest)], check=True)
    verify_pages(dest)
