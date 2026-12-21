"""Check tracked documentation and Markdown shipped in dependency archives."""
from pathlib import Path
import re
import subprocess
import tarfile

internal = re.compile(
    r'(?i)(?:^|/)(?:\.claude|\.codex|council|internal|private|runbooks?)(?:/|[.\-_])'
    r'|(?:^|/)(?:agents|claude|rtk|todo|backlog|handoff)\.md$'
    r'|/(?:home|Users)/[\w.-]+/|\b(?:founder|council)\s*:'
    r'|\.claude/|\.codex/|github\.com/gnicod/(?:rideplanner|terrae)-internal\b',
    re.MULTILINE,
)
markdown = re.compile(r'\.(?:mdx?|markdown|mkd|mdown)$', re.I)
errors = []


def check(name, data):
    if internal.search(name) or internal.search(data.decode('utf-8')):
        errors.append(name)


for entry in subprocess.check_output(['git', 'ls-files', '-z']).decode().split('\0'):
    if markdown.search(entry):
        check(entry, Path(entry).read_bytes())
    elif entry.endswith(('.tgz', '.tar.gz')):
        with tarfile.open(entry) as archive:
            for member in archive:
                if member.isfile() and markdown.search(member.name):
                    check(entry + '/' + member.name, archive.extractfile(member).read())

if errors:
    raise SystemExit('Review internal documentation in ' + ', '.join(errors))
