"""Generate standalone Max Reader notices from the locked local Cargo cache."""
import argparse
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
TARGET = 'aarch64-apple-darwin'


def packages():
    data = json.loads(subprocess.check_output([
        'cargo', 'metadata', '--format-version', '1', '--locked', '--offline',
        '--filter-platform', TARGET], cwd=ROOT))
    nodes = {n['id']: n for n in data['resolve']['nodes']}
    root = data['resolve']['root']
    pending = [root]
    seen = set()
    while pending:
        key = pending.pop()
        if key in seen:
            continue
        seen.add(key)
        for dep in nodes[key]['deps']:
            if any(k['kind'] is None for k in dep['dep_kinds']):
                pending.append(dep['pkg'])
    return sorted((p for p in data['packages'] if p['id'] in seen - {root}),
                  key=lambda p: (p['name'], p['version'], p['source']))


SUPPLEMENTS = ROOT / 'docs/licenses'
# Crate archives that omit workspace license files. See docs/licenses/README.md.
EXTRA = {
    'accesskit': ['MIT', 'accesskit-chromium'],
    'accesskit_consumer': ['MIT', 'accesskit-chromium'],
    'rune-accesskit-macos': ['MIT', 'accesskit-chromium'],
    'dasp_frame': ['dasp-MIT'], 'dasp_sample': ['dasp-MIT'],
    'profiling': ['profiling-MIT'], 'pulp-wasm-simd-flag': ['pulp-MIT'],
    'spirv': ['spirv-Apache'], 'taffy': ['taffy-MIT'],
    'dispatch': ['MIT'], 'mac': ['MIT'], 'xn': ['MIT'],
    'qppocr': ['MIT'], 'qppocr-core': ['MIT'], 'qppocr-kernels': ['MIT'],
}


def license_files(p, rune, mpl):
    directory = Path(p['manifest_path']).parent
    files = set()
    if p['license_file']:
        files.add(directory / p['license_file'])
    for path in directory.rglob('*'):
        name = path.name.lower()
        if name.startswith(('license', 'licence', 'copyright', 'copying', 'notice',
                            'unlicense', 'patents', 'third-party', 'third_party')):
            if path.is_file() and path.suffix not in ('.rs', '.c', '.h'):
                files.add(path)
    if directory.parent == rune / 'crates':
        files.add(rune / 'LICENSE')
    if p['license'] == 'MPL-2.0' and not files:
        files.add(mpl)
    extra = EXTRA.get(p['name'], [])
    if p['repository'] == 'https://github.com/madsmtm/objc2':
        extra = ['MIT', 'objc2'] if 'MIT' in p['license'] else []
    for stem in extra:
        files.add(SUPPLEMENTS / (stem + '.txt'))
    if not any(path.name.lower().startswith(('licen', 'copying', 'unlicense'))
               or path.parent == SUPPLEMENTS or p['license_file'] for path in files):
        raise ValueError(f"Missing license for {p['name']} {p['version']}")
    for path in sorted(files, key=lambda x: (x.name, x.parts[-3:])):
        text = path.read_text(encoding='utf-8-sig').strip()
        if not text or '\0' in text:
            raise ValueError(f'Invalid notice: {path}')
        yield path.relative_to(directory) if path.is_relative_to(directory) else path.name, text


def copyrights(directory):
    # Some projects, notably AccessKit and ring, place attribution in headers.
    notices = set()
    for path in directory.rglob('*'):
        if path.relative_to(directory).parts[0] in ('tests', 'examples', 'benches'):
            continue
        if path.suffix.lower() not in ('.rs', '.h', '.c', '.cpp', '.s', '.m', '.metal'):
            continue
        with path.open('rb') as f:
            for line in f.read(4096).decode(errors='ignore').splitlines():
                line = line.lstrip(' \t/!*#;').rstrip(' */')
                if line.lower().startswith('copyright ') and any(c.isdigit() for c in line):
                    notices.add(line)
    return sorted(notices)


def fonts(rune):
    # Name table IDs 0 and 13 of the pinned Rune fonts.
    names = {'Inter-Regular.ttf', 'Inter-Medium.ttf', 'Inter-SemiBold.ttf',
             'IBMPlexMono-Regular.ttf'}
    if {x.name for x in (rune / 'crates/rune/assets').glob('*.ttf')} != names:
        raise ValueError('Rune font inventory changed, review font licenses')
    ofl = rune / 'crates/rune-kit-core/assets/math/OFL.txt'
    return '''Embedded Rune fonts
Inter Regular, Medium and SemiBold: Copyright 2016 The Inter Project Authors
IBM Plex Mono Regular: Copyright 2017 IBM Corp. All rights reserved.
Copyright © 2017 IBM Corp. with Reserved Font Name "Plex"
Both families are licensed under the SIL Open Font License 1.1.

''' + ofl.read_text(encoding='utf-8').strip()


def generate():
    graph = packages()
    dirs = {p['name']: Path(p['manifest_path']).parent for p in graph}
    rune = dirs['rune'].parents[1]
    mpl = dirs['cssparser'] / 'LICENSE'
    sections = ['Max Reader | macOS arm64', (ROOT / 'LICENSE').read_text(encoding='utf-8').strip(),
                '''Models (information only)
No model weights are bundled. Phonon 31M, voice embeddings and PP-OCRv6 Tiny
are separate downloads. The optional gated Phonon 4.5M nine-voice checkpoint
is user-supplied and noncommercial. Separate model terms apply.''', fonts(rune),
                f'''Third-party software ({len(graph)} packages)
Locked normal dependencies for {TARGET}, including macro dependencies.
Shared license texts appear once below, referenced by number. For MPL-2.0
components, the Source links provide the exact source archives under MPL-2.0.''']
    texts = {}
    for p in graph:
        name, version = p['name'], p['version']
        directory = Path(p['manifest_path']).parent
        if p['source'].startswith('registry+'):
            url = f'https://static.crates.io/crates/{name}/{name}-{version}.crate'
        else:
            repo, rev = p['source'][4:].split('#')
            url = (repo.split('?')[0].removesuffix('.git') + '/tree/' + rev + '/'
                   + str(directory.relative_to(rune)))
        lines = [f"{name} {version} | {p['license'] or p['license_file']}", 'Source: ' + url]
        if p['authors']:
            lines.append('Authors: ' + ', '.join(p['authors']))
        elif p['repository'] == 'https://github.com/madsmtm/objc2':
            lines.append('Attribution: objc2 contributors (madsmtm/objc2)')
        lines.extend(copyrights(directory))
        for filename, text in license_files(p, rune, mpl):
            ref = texts.setdefault(text, len(texts) + 1)
            lines.append(f'[{ref}] {filename}')
        sections.append('\n'.join(lines))
    sections.append('LICENSE TEXTS AND NOTICES')
    sections.extend(f'[{ref}]\n{text}' for text, ref in texts.items())
    return '\n\n'.join(sections) + '\n'


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path, metavar='OUTPUT')
    args = parser.parse_args()
    args.output.write_text(generate(), encoding='utf-8')
