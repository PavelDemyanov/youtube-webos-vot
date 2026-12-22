#!/usr/bin/env python3
"""Build a release ipk of the separate Cobalt app without rebuilding Cobalt in Docker.

Takes the published youtube.vot.cobalt_101.5.2_arm.ipk, whose engine is unchanged since,
and replaces only what this repository changes: the userscript, the G5 volume patch in
the engine (patch-binary-volume-ease.py), the blue launcher icons and the version. All
other files keep their content, order, mode and owner. The hash and the size of the
result are written to vot-mod/cobalt-packages.json for the Homebrew Channel catalog.

    npm run build
    python3 cobalt-port/repack-ipk.py <youtube.vot.cobalt_101.5.2_arm.ipk> <output dir>
"""
import gzip
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import tempfile

APP_ID = 'youtube.vot.cobalt'
STOCK_SHA256 = 'aa28620a6da7ed1f88e56dda54e8d491f4f2301388aaec2daf5259990804ae35'  # 101.5.2
APP_DIR = f'usr/palm/applications/{APP_ID}'
PORT = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(PORT)


def read(*path):
    with open(os.path.join(*path), 'rb') as f:
        return f.read()


def read_ar(data):
    assert data[:8] == b'!<arch>\n', 'not an ipk'
    pos, entries = 8, []
    while pos < len(data):
        header = data[pos:pos + 60]
        size = int(header[48:58])
        entries.append((header[:16].decode().rstrip(' /'), header, data[pos + 60:pos + 60 + size]))
        pos += 60 + size + (size & 1)
    return entries


def rewrite_tar(data, edit):
    """Copy a .tar.gz; edit(name, content) returns the new content of a file."""
    out = io.BytesIO()
    source = tarfile.open(fileobj=io.BytesIO(data), mode='r:gz')
    with gzip.GzipFile(fileobj=out, mode='wb', mtime=0, compresslevel=9) as packed:
        with tarfile.open(fileobj=packed, mode='w', format=source.format) as target:
            for member in source.getmembers():
                if not member.isfile():
                    target.addfile(member)
                    continue
                content = edit(member.name.removeprefix('./'), source.extractfile(member).read())
                member.size = len(content)
                target.addfile(member, io.BytesIO(content))
    return out.getvalue()


def patched_engine(content):
    with tempfile.TemporaryDirectory() as tmp:
        src, dst = os.path.join(tmp, 'cobalt'), os.path.join(tmp, 'cobalt.patched')
        with open(src, 'wb') as f:
            f.write(content)
        subprocess.run([sys.executable, os.path.join(PORT, 'patch-binary-volume-ease.py'), src, dst],
                       check=True, stdout=subprocess.DEVNULL)
        return read(dst)


def main(stock, out_dir):
    ipk = read(stock)
    if hashlib.sha256(ipk).hexdigest() != STOCK_SHA256:
        sys.exit(f'{stock}: not the published {APP_ID} 101.5.2 package')
    major, rest = json.loads(read(ROOT, 'vot-mod/package.json'))['version'].split('.', 1)
    version = f'{int(major) + 100}.{rest}'

    def set_version(content):
        text, count = re.subn(r'"version": "[^"]*"', f'"version": "{version}"', content.decode())
        assert count == 1
        return text.encode()

    launcher = os.path.join(ROOT, 'vot-mod/assets/launcher-blue')
    edits = {
        f'{APP_DIR}/cobalt': patched_engine,
        f'{APP_DIR}/content/web/adblock/adblockPreload.js': lambda _: (
            read(PORT, 'inject/prefix.js') + read(ROOT, 'dist/webOSUserScripts/userScript.js')
            + read(PORT, 'inject/suffix.js')),
        f'{APP_DIR}/icon.png': lambda _: read(launcher, 'icon-blue-vot.png'),
        f'{APP_DIR}/largeIcon.png': lambda _: read(launcher, 'largeIcon-blue-vot.png'),
        f'{APP_DIR}/appinfo.json': set_version,
        f'usr/palm/packages/{APP_ID}/packageinfo.json': set_version,
    }
    pending, growth = set(edits), 0

    def edit_data(name, content):
        nonlocal growth
        if name not in edits:
            return content
        pending.discard(name)
        changed = edits[name](content)
        growth += len(changed) - len(content)
        return changed

    def edit_control(name, content):
        assert name == 'control'
        text = re.sub(r'(?m)^Version: .*$', f'Version: {version}', content.decode())
        return re.sub(r'(?m)^Installed-Size: (\d+)$',
                      lambda m: f'Installed-Size: {int(m[1]) + growth}', text).encode()

    parts = {name: (header, content) for name, header, content in read_ar(ipk)}
    assert list(parts) == ['debian-binary', 'control.tar.gz', 'data.tar.gz'], list(parts)
    data = rewrite_tar(parts['data.tar.gz'][1], edit_data)
    assert not pending, f'missing in the package: {pending}'
    control = rewrite_tar(parts['control.tar.gz'][1], edit_control)

    result = b'!<arch>\n'
    for name, content in (('debian-binary', parts['debian-binary'][1]),
                          ('control.tar.gz', control), ('data.tar.gz', data)):
        header = parts[name][0]
        result += header[:48] + str(len(content)).encode().ljust(10) + header[58:]
        result += content + b'\n' * (len(content) & 1)

    file = f'{APP_ID}_{version}_arm.ipk'
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, file), 'wb') as f:
        f.write(result)

    catalog_path = os.path.join(ROOT, 'vot-mod/cobalt-packages.json')
    catalog = json.loads(read(catalog_path))
    catalog['version'] = f'{major}.{rest}'
    entry = next(p for p in catalog['packages'] if p['id'] == APP_ID)
    entry.update(file=file, sha256=hashlib.sha256(result).hexdigest(), size=len(result))
    with open(catalog_path, 'w', encoding='utf-8') as f:
        json.dump(catalog, f, ensure_ascii=False, indent=2)
        f.write('\n')
    print(f"{file}: {len(result)} bytes, sha256 {entry['sha256']}")


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(*sys.argv[1:])
