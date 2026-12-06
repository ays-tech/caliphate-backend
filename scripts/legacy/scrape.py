#!/usr/bin/env python3
"""
Download all content from the OLD caliphatemakhtaba.com PHP site into a local folder:
authors (name, bio, photo) and books (title, cover, status, date, language, PDF).

Usage:  python3 -I scripts/legacy/scrape.py [OUT_DIR]      (default: ./legacy-data)

Resumable: files already downloaded are skipped, so just run it again after errors.
The domain now points at Vercel, so requests are pinned to the old host's IP.
Writes OUT_DIR/manifest.json, which scripts/legacy/import.ts reads.
"""
import html
import json
import os
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import quote

HOST = "caliphatemakhtaba.com"
OLD_IP = os.environ.get("OLD_IP", "51.38.146.100")
BASE = f"https://{HOST}/"
OUT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else "legacy-data")
PAGES = os.path.join(OUT, "pages")
FILES = os.path.join(OUT, "files")


def url_for(path):
    # Old site paths contain spaces and Arabic; keep query syntax intact
    return BASE + quote(path, safe="/?&=%:.-_~")


def fetch(path, dest, tries=4, timeout=120, min_bytes=1):
    """Download BASE+path to dest. Returns True on success. Skips if already there."""
    if os.path.exists(dest) and os.path.getsize(dest) >= min_bytes:
        return True
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    tmp = dest + ".part"
    for attempt in range(1, tries + 1):
        r = subprocess.run(
            ["curl", "-s", "-m", str(timeout), "--resolve", f"{HOST}:443:{OLD_IP}",
             "-o", tmp, "-w", "%{http_code}", url_for(path)],
            capture_output=True, text=True,
        )
        code = r.stdout.strip()
        if r.returncode == 0 and code == "200" and os.path.getsize(tmp) >= min_bytes:
            os.replace(tmp, dest)
            return True
        print(f"  retry {attempt}/{tries} {path} (curl={r.returncode} http={code})", flush=True)
        time.sleep(3 * attempt)
    if os.path.exists(tmp):
        os.remove(tmp)
    return False


def page(path, name):
    dest = os.path.join(PAGES, name)
    if not fetch(path, dest, min_bytes=200):
        raise SystemExit(f"Could not fetch {path}. Run the script again to resume.")
    return open(dest, encoding="utf-8", errors="ignore").read()


def text(s):
    s = re.sub(r"(?s)<[^>]+>", " ", s)
    return re.sub(r"\s+", " ", html.unescape(s)).strip()


def safe_name(path):
    return re.sub(r"[^A-Za-z0-9._-]+", "_", path.split("/")[-1])[-80:]


# ── Authors ──────────────────────────────────────────────────────────
print("→ Authors")
authors_html = page("Authors.php", "authors.html")
authors = []
for m in re.finditer(
    r'<img src="([^"]+)"[^>]*class="author-image">\s*<div class="author-name[^"]*">(.*?)</div>'
    r'.*?view_books\.php\?Aid=(\d+)', authors_html, re.S):
    authors.append({"legacyId": int(m.group(3)), "name": text(m.group(2)), "image": m.group(1)})
print(f"  {len(authors)} authors")

books = {}  # legacyId -> book

def parse_book_items(t, author_id=None):
    for m in re.finditer(r'<div class="book-item"[^>]*>(.*?)<div class="icons">', t, re.S):
        b = m.group(1)
        bid = re.search(r"readbook\.php\?bookid=(\d+)&(?:amp;)?language=([^\"&]+)", b)
        if not bid:
            continue
        lid = int(bid.group(1))
        book = books.setdefault(lid, {"legacyId": lid})
        book["title"] = text(re.search(r"<h1>(.*?)</h1>", b, re.S).group(1))
        img = re.search(r'<img src="([^"]+)"', b)
        book["cover"] = img.group(1) if img else None
        book["readLanguage"] = bid.group(2)
        date = re.search(r"Date:\s*([0-9-]+)", b)
        book["date"] = date.group(1) if date else None
        lang = re.search(r"Language:\s*([A-Za-z]+)", b)
        book["language"] = lang.group(1).upper() if lang else "ARABIC"
        pub = re.search(r"Published:\s*(\w+)", b)
        if pub:
            book["published"] = pub.group(1).lower() == "yes"
        if author_id is not None:
            book["authorLegacyId"] = author_id


for a in authors:
    t = page(f"view_books.php?Aid={a['legacyId']}", f"author_{a['legacyId']}.html")
    about = re.search(r'<div class="about-authors">(.*?)<h5>', t, re.S)
    a["biography"] = text(about.group(1)) if about else ""
    before = len(books)
    parse_book_items(t, a["legacyId"])
    print(f"  {a['name'][:40]:40} books on page: {len(books) - before}")

# ── Full book list (also catches books not linked to an author) ──────
print("→ Ebooks list")
t = page("Ebooks.php", "ebooks.html")
for m in re.finditer(r'<div class="card shadow-sm h-100">(.*?)<div class="card-footer', t, re.S):
    b = m.group(1)
    bid = re.search(r"readbook\.php\?bookid=(\d+)&(?:amp;)?language=([^\"&]+)", b)
    if not bid:
        continue
    lid = int(bid.group(1))
    book = books.setdefault(lid, {"legacyId": lid})
    book.setdefault("title", text(re.search(r'<h5 class="card-title[^"]*">(.*?)</h5>', b, re.S).group(1)))
    img = re.search(r'<img src="([^"]+)"', b)
    book.setdefault("cover", img.group(1) if img else None)
    book.setdefault("readLanguage", bid.group(2))
    date = re.search(r"Date:\s*([0-9-]+)", b)
    book.setdefault("date", date.group(1) if date else None)
    lang = re.search(r"Language:\s*([A-Za-z]+)", b)
    book.setdefault("language", lang.group(1).upper() if lang else "ARABIC")
    badge = re.search(r'<span class="badge[^"]*">\s*(\w+)', b)
    if badge:
        book.setdefault("published", badge.group(1).lower() == "published")
print(f"  {len(books)} books total, "
      f"{sum(1 for b in books.values() if 'authorLegacyId' not in b)} without an author link")

# ── Images ───────────────────────────────────────────────────────────
print("→ Images")
images = {a["image"] for a in authors} | {b["cover"] for b in books.values() if b.get("cover")}
img_map = {}
for path in sorted(images):
    dest = os.path.join(FILES, "images", safe_name(path))
    img_map[path] = os.path.relpath(dest, OUT) if fetch(path, dest, min_bytes=100) else None
for a in authors:
    a["imageFile"] = img_map.get(a["image"])
for b in books.values():
    b["coverFile"] = img_map.get(b.get("cover"))
print(f"  {sum(1 for v in img_map.values() if v)}/{len(img_map)} images")

# ── PDFs ─────────────────────────────────────────────────────────────
print("→ Book files (this is the slow part)")
done = [0]

def get_pdf(b):
    dest = os.path.join(FILES, "books", f"{b['legacyId']}.pdf")
    ok = fetch(f"readbook.php?bookid={b['legacyId']}&language={b.get('readLanguage', 'ARABIC')}",
               dest, timeout=300, min_bytes=1000)
    if ok:
        with open(dest, "rb") as f:
            head = f.read(5)
        if head != b"%PDF-":
            print(f"  ⚠ book {b['legacyId']} is not a PDF (starts {head!r})", flush=True)
            os.replace(dest, dest + ".notpdf")
            ok = False
    b["pdfFile"] = os.path.relpath(dest, OUT) if ok else None
    done[0] += 1
    if done[0] % 10 == 0:
        print(f"  {done[0]}/{len(books)}", flush=True)

with ThreadPoolExecutor(max_workers=3) as pool:
    list(pool.map(get_pdf, sorted(books.values(), key=lambda b: b["legacyId"])))

missing = [b["legacyId"] for b in books.values() if not b.get("pdfFile")]
manifest = {
    "source": BASE,
    "scrapedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    "authors": authors,
    "books": sorted(books.values(), key=lambda b: b["legacyId"]),
}
with open(os.path.join(OUT, "manifest.json"), "w", encoding="utf-8") as f:
    json.dump(manifest, f, ensure_ascii=False, indent=1)

print(f"\n✓ {len(authors)} authors, {len(books)} books, {len(books) - len(missing)} PDFs")
if missing:
    print(f"⚠ {len(missing)} PDFs missing: {missing[:30]}{' …' if len(missing) > 30 else ''}")
    print("  Run the script again to retry them.")
print(f"Manifest: {os.path.join(OUT, 'manifest.json')}")
