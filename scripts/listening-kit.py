"""Export two offline listening samples on macOS without playing them."""

import argparse
from pathlib import Path
import re
import subprocess
from zipfile import ZipFile


def write_book(path):
    chapters = [
        ("The Ticket", "On May 6, 2025, Dr. Bell paid $3.50 for a ticket.",
         "The clerk leaned closer. 'Listen for the bell.'"),
        ("The Crossing", "Two notes rang across the water. It was 8 a.m.",
         "By June 1, tickets would cost $4.25. Today the river was hers."),
    ]
    with ZipFile(path, 'x') as book:
        book.writestr('mimetype', 'application/epub+zip')
        book.writestr('META-INF/container.xml', '''<container version="1.0"
          xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
          <rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles>
        </container>''')
        book.writestr('book.opf', '''<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
          <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
            <dc:identifier id="id">max-reader:bell</dc:identifier>
            <dc:title>River Bell</dc:title><dc:language>en</dc:language>
            <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
          </metadata>
          <manifest>
            <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
            <item id="one" href="1.xhtml" media-type="application/xhtml+xml"/>
            <item id="two" href="2.xhtml" media-type="application/xhtml+xml"/>
          </manifest>
          <spine><itemref idref="one"/><itemref idref="two"/></spine>
        </package>''')
        links = []
        for i, (title, first, last) in enumerate(chapters, 1):
            links.append(f'<li><a href="{i}.xhtml">{title}</a></li>')
            book.writestr(f'{i}.xhtml', f'''<html xmlns="http://www.w3.org/1999/xhtml">
              <head><title>{title}</title></head>
              <body><h1>{title}</h1><p>{first}</p><p>{last}</p></body></html>''')
        book.writestr('nav.xhtml', f'''<html xmlns="http://www.w3.org/1999/xhtml"
          xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head>
          <body><nav epub:type="toc"><ol>{''.join(links)}</ol></nav></body></html>''')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path, help='new directory under an existing parent')
    parser.add_argument('--bin', type=Path,
                        default='target/release/Max Reader.app/Contents/MacOS/max-reader')
    args = parser.parse_args()
    output = args.output.absolute()
    try:
        output.mkdir()
        book = output / 'river-bell.epub'
        write_book(book)
        for number, voice in enumerate(('reuben', 'zoey'), 1):
            audio = output / f'{voice}.m4a'
            subprocess.run([args.bin.absolute(), '--offline', 'audiobook', book, audio,
                            '-v', str(number)], check=True)
            info = subprocess.check_output(['/usr/bin/afinfo', audio], text=True)
            print(info)
            duration = re.search(r'estimated duration:\s*([0-9.]+)', info)
            if not (re.search(r"1 ch,\s*24000 Hz,\s*'?aac\b", info)
                    and duration and float(duration[1]) > 0):
                parser.exit(1, f'Expected positive-duration mono 24 kHz AAC: {audio}\n')
    except (OSError, subprocess.CalledProcessError) as error:
        parser.exit(1, f'{error}\n')


if __name__ == '__main__':
    main()
