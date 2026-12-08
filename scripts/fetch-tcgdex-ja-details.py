#!/usr/bin/env python3
"""Fetch per-card details from TCGdex ja API, resume-friendly.

Reads data/catalog/tcgdex-ja/cards.json (id list), fetches
https://api.tcgdex.net/v2/ja/cards/{id} for each id missing from the cache,
and writes one JSON per card under data/catalog/tcgdex-ja/cards/{id}.json.
Safe to re-run: cached cards are skipped. Polite: small concurrency + delay.
"""
import json
import sys
import time
import urllib.request
import urllib.error
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "data" / "catalog" / "tcgdex-ja"
CACHE = ROOT / "cards"
CACHE.mkdir(parents=True, exist_ok=True)
BASE = "https://api.tcgdex.net/v2/ja/cards/"
CONCURRENCY = 6
DELAY = 0.05  # seconds between dispatching requests


def fetch_one(card_id: str) -> str:
    dest = CACHE / f"{card_id}.json"
    if dest.exists():
        return "cached"
    url = BASE + card_id
    req = urllib.request.Request(url, headers={"User-Agent": "charsi-catalog-builder/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            payload = resp.read()
        data = json.loads(payload)
    except urllib.error.HTTPError as err:
        if err.code == 404:
            dest.write_text(json.dumps({"_missing": True}))
            return "missing"
        return f"http-{err.code}"
    except Exception as err:  # noqa: BLE001 - retry next run; never crash the batch
        return f"error:{err}"
    dest.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")))
    return "fetched"


def main() -> None:
    cards = json.loads((ROOT / "cards.json").read_text())
    ids = [c["id"] for c in cards]
    todo = [i for i in ids if not (CACHE / f"{i}.json").exists()]
    print(f"total={len(ids)} cached={len(ids) - len(todo)} todo={len(todo)}", flush=True)
    counts: dict[str, int] = {}
    with ThreadPoolExecutor(max_workers=CONCURRENCY) as pool:
        for i, result in enumerate(pool.map(fetch_one, todo)):
            key = result.split(":")[0]
            counts[key] = counts.get(key, 0) + 1
            if (i + 1) % 500 == 0:
                print(f"{i + 1}/{len(todo)} {counts}", flush=True)
            time.sleep(DELAY)
    print(f"done {counts}", flush=True)


if __name__ == "__main__":
    main()
