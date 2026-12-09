#!/usr/bin/env python3
"""Build data/catalog/pokemon-ja.json from the cached TCGdex ja API responses.

    python3 scripts/fetch-tcgdex-ja-details.py   # fill data/catalog/tcgdex-ja/cards/ (resume-friendly)
    python3 scripts/build-catalog-ja.py           # write data/catalog/pokemon-ja.json

The English catalog (data/catalog/pokemon.json, built by build-catalog.py
from PokemonTCG/pokemon-tcg-data) is untouched: it has no Japanese source
(pokemon-tcg-data ships en only). The Japanese catalog comes from TCGdex
/v2/ja/ (note: "ja", not "jp"). Raw API responses are cached under
data/catalog/tcgdex-ja/ so rebuilds do not re-fetch: cards.json + sets.json
(list endpoints) and sets/{id}.json + cards/{id}.json (detail endpoints).

Coverage limit, found Dec 8 2026: TCGdex lists 204 ja sets, but 80 of them
have zero cards in TCGdex (their set entries exist; e.g. ADV2, BW1a).
The catalog therefore holds the 13,361 cards TCGdex actually has, across
124 sets. The 80 empty sets are still listed (with their card counts) so a
later TCGdex update can fill them without a schema change.

How a Japanese card becomes findable in English
-----------------------------------------------
TCGdex gives Japanese names only, and normalize() strips non-Latin text, so
a Japanese name alone yields no search tokens. Each ja row carries:
  - alias: the English display name. Curated override first
    (data/catalog/ja-aliases.json), else "<Trainer>'s <Species>" for
    "<Trainer>の<Pokemon>" names via the trainer map, else the Pokedex
    species name derived from the card's dex number (e.g. dex 197 ->
    "Umbreon"), with Latin suffixes (ex/GX/V/VMAX/VSTAR) kept.
  - search: extra Latin tokens — the species name, romaji transliteration
    of the Japanese name (Hepburn), and curated nicknames.
Pure romaji is NOT enough on its own: katakana transliterates Pokemon
names to their Japanese pronunciation (ウンブレオン -> "unburion", not
"Umbreon"), so the species map does the heavy lifting and romaji only
covers trainer names and other Latin-less words. Trainer cards with no
dex number and no curated alias keep their Japanese display name.

Hand-verified scan URLs for cards TCGdex has no art for live in the
"images" map in ja-aliases.json (card id -> URL, e.g. a Bulbapedia
archive link) and are applied over the empty TCGdex fields below, so a
rebuild keeps them. The Japanese cards that stay imageless get a
best-effort Limitless scan URL at load time instead (see
src/lib/ja-images.ts) — that is runtime, not catalog data.

Japanese card ids are namespaced "ja-<tcgdex id>" (e.g. ja-VS1-091) and
set ids "ja-<tcgdex set>" because four set ids (neo1-neo4) collide with
the English catalog's ids.
"""

import json
import re
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
JA_DIR = ROOT / "data" / "catalog" / "tcgdex-ja"
EN_CATALOG = ROOT / "data" / "catalog" / "pokemon.json"
ALIASES_FILE = ROOT / "data" / "catalog" / "ja-aliases.json"
DEST = ROOT / "data" / "catalog" / "pokemon-ja.json"

# ---------------------------------------------------------------- romaji
# Hepburn transliteration for katakana/hiragana. Search tokens only.
_KANA = {
    "ア": "a", "イ": "i", "ウ": "u", "エ": "e", "オ": "o",
    "カ": "ka", "キ": "ki", "ク": "ku", "ケ": "ke", "コ": "ko",
    "サ": "sa", "シ": "shi", "ス": "su", "セ": "se", "ソ": "so",
    "タ": "ta", "チ": "chi", "ツ": "tsu", "テ": "te", "ト": "to",
    "ナ": "na", "ニ": "ni", "ヌ": "nu", "ネ": "ne", "ノ": "no",
    "ハ": "ha", "ヒ": "hi", "フ": "fu", "ヘ": "he", "ホ": "ho",
    "マ": "ma", "ミ": "mi", "ム": "mu", "メ": "me", "モ": "mo",
    "ヤ": "ya", "ユ": "yu", "ヨ": "yo",
    "ラ": "ra", "リ": "ri", "ル": "ru", "レ": "re", "ロ": "ro",
    "ワ": "wa", "ヲ": "wo", "ン": "n",
    "ガ": "ga", "ギ": "gi", "グ": "gu", "ゲ": "ge", "ゴ": "go",
    "ザ": "za", "ジ": "ji", "ズ": "zu", "ゼ": "ze", "ゾ": "zo",
    "ダ": "da", "ヂ": "ji", "ヅ": "zu", "デ": "de", "ド": "do",
    "バ": "ba", "ビ": "bi", "ブ": "bu", "ベ": "be", "ボ": "bo",
    "パ": "pa", "ピ": "pi", "プ": "pu", "ペ": "pe", "ポ": "po",
    "ヴ": "vu",
}
_DIGRAPH = {
    "キャ": "kya", "キュ": "kyu", "キョ": "kyo",
    "シャ": "sha", "シュ": "shu", "ショ": "sho",
    "チャ": "cha", "チュ": "chu", "チョ": "cho",
    "ニャ": "nya", "ニュ": "nyu", "ニョ": "nyo",
    "ヒャ": "hya", "ヒュ": "hyu", "ヒョ": "hyo",
    "ミャ": "mya", "ミュ": "myu", "ミョ": "myo",
    "リャ": "rya", "リュ": "ryu", "リョ": "ryo",
    "ギャ": "gya", "ギュ": "gyu", "ギョ": "gyo",
    "ジャ": "ja", "ジュ": "ju", "ジョ": "jo",
    "ヂャ": "ja", "ヂュ": "ju", "ヂョ": "jo",
    "ビャ": "bya", "ビュ": "byu", "ビョ": "byo",
    "ピャ": "pya", "ピュ": "pyu", "ピョ": "pyo",
    "ファ": "fa", "フィ": "fi", "フェ": "fe", "フォ": "fo", "フュ": "fyu",
    "ティ": "ti", "ディ": "di",
    "ウィ": "wi", "ウェ": "we", "ウォ": "wo",
    "ヴァ": "va", "ヴィ": "vi", "ヴェ": "ve", "ヴォ": "vo",
    "チェ": "che", "シェ": "she", "ジェ": "je",
    "ツァ": "tsa", "ツィ": "tsi", "ツェ": "tse", "ツォ": "tso",
    "イェ": "ye",
}
_SMALL_TSU = {"ッ", "っ"}
_LONG = {"ー"}
_VOWELS = "aiueo"


def _to_katakana(text: str) -> str:
    out = []
    for char in text:
        code = ord(char)
        # Hiragana U+3041..U+3096 -> katakana U+30A1..U+30F6.
        if 0x3041 <= code <= 0x3096:
            out.append(chr(code + 0x60))
        else:
            out.append(char)
    return "".join(out)


def romaji(text: str) -> str:
    """Kana text -> space-separated Hepburn romaji. Kanji/Latin runs pass through split.

    Japanese has no word spaces, so の (the possessive particle) is treated
    as a word boundary: カレンのウンブレオン -> "karen unbureon". Kanji
    cannot be transliterated without a dictionary and are skipped.
    """
    kata = _to_katakana(text)
    out: list[str] = []
    current = ""
    current_kind: str | None = None

    def push(piece: str, kind: str) -> None:
        nonlocal current, current_kind
        if current and current_kind != kind:
            out.append(current)
            current = ""
        current += piece
        current_kind = kind

    i = 0
    while i < len(kata):
        char = kata[i]
        two = kata[i : i + 2]
        if char in {"の", "ノ"}:
            if current:
                out.append(current)
                current = ""
                current_kind = None
            i += 1
            continue
        if two in _DIGRAPH:
            push(_DIGRAPH[two], "kana")
            i += 2
            continue
        if char in _SMALL_TSU:
            nxt = kata[i + 1] if i + 1 < len(kata) else ""
            nxt_two = kata[i + 1 : i + 3]
            nxt_sound = _DIGRAPH.get(nxt_two) or _KANA.get(nxt, "")
            if nxt_sound and nxt_sound[0] not in _VOWELS:
                push(nxt_sound[0], "kana")
            i += 1
            continue
        if char in _LONG:
            if current and current[-1] in _VOWELS:
                current += current[-1]
            i += 1
            continue
        if char in _KANA:
            push(_KANA[char], "kana")
            i += 1
            continue
        if char.isascii() and (char.isalnum()):
            push(char.lower(), "latin")
            i += 1
            continue
        if current:
            out.append(current)
            current = ""
            current_kind = None
        i += 1
    if current:
        out.append(current)
    return " ".join(out)


# ---------------------------------------------------------------- species
_SUFFIXES = {"ex", "gx", "v", "vmax", "vstar", "break", "mega", "lv.x", "x", "δ", "◇", "★", "☆"}
_PREFIXES = {"dark", "light", "shining", "crystal"}
_LATIN_SUFFIX_DISPLAY = {"ex": "ex", "gx": "GX", "v": "V", "vmax": "VMAX", "vstar": "VSTAR", "lv.x": "LV.X"}


def _base_name(name: str) -> str:
    tokens = name.split()
    while tokens and tokens[0].lower().strip(".'") in _PREFIXES:
        tokens.pop(0)
    while tokens and tokens[-1].lower().strip(".'") in _SUFFIXES:
        tokens.pop()
    return " ".join(tokens)


def species_map(en_cards: list[dict]) -> dict[int, str]:
    """dex number -> most common base English species name in the en catalog."""
    votes: dict[int, Counter] = defaultdict(Counter)
    for card in en_cards:
        dex = card.get("dex")
        name = card.get("name") or ""
        if not dex or not name:
            continue
        if "'s" in name or "&" in name:
            continue  # trainer's Pokemon / TAG TEAMs would pollute the vote
        base = _base_name(name)
        if base:
            votes[dex][base] += 1
    return {dex: counter.most_common(1)[0][0] for dex, counter in votes.items() if counter}


def latin_suffixes(name: str) -> list[str]:
    found: list[str] = []
    for token in re.findall(r"[A-Za-z][A-Za-z.]*", name):
        key = token.lower()
        if key in _LATIN_SUFFIX_DISPLAY and _LATIN_SUFFIX_DISPLAY[key] not in found:
            found.append(_LATIN_SUFFIX_DISPLAY[key])
    return found


# ---------------------------------------------------------------- build
def norm_phrase(value: str) -> str:
    return " ".join(value.lower().replace("é", "e").replace("—", " ").replace("–", " ").replace("'", "").split())


def main() -> None:
    en = json.loads(EN_CATALOG.read_text())
    en_set_ids = {s["id"] for s in en["sets"]}
    species = species_map(en["cards"])
    curated = json.loads(ALIASES_FILE.read_text())
    card_aliases = curated.get("cards", {})
    set_aliases = curated.get("sets", {})
    trainers = curated.get("trainers", {})
    adjectives = curated.get("adjectives", {})
    image_overrides = curated.get("images", {})

    sets_list = json.loads((JA_DIR / "sets.json").read_text())
    cards_list = json.loads((JA_DIR / "cards.json").read_text())
    list_by_id = {c["id"]: c for c in cards_list}

    # ---- sets
    sets = []
    for entry in sets_list:
        tid = entry["id"]
        detail_path = JA_DIR / "sets" / f"{tid}.json"
        detail = json.loads(detail_path.read_text()) if detail_path.exists() else {}
        serie = (detail.get("serie") or {}).get("name") or ""
        alias_entry = set_aliases.get(tid, {})
        sets.append(
            {
                "id": f"ja-{tid}",
                "name": entry["name"],
                "series": serie,
                "code": tid,
                "printed": (entry.get("cardCount") or {}).get("official") or 0,
                "total": (entry.get("cardCount") or {}).get("total") or 0,
                "released": detail.get("releaseDate") or "",
                "symbol": "",
                "lang": "ja",
                **({"alias": alias_entry["alias"]} if alias_entry.get("alias") else {}),
            }
        )
    set_ids = {s["id"] for s in sets}

    # ---- set aliases (phrase -> [set id])
    aliases: dict[str, list[str]] = {}

    def add_alias(phrase: str, set_id: str) -> None:
        key = norm_phrase(phrase)
        if not key:
            return
        bucket = aliases.setdefault(key, [])
        if set_id not in bucket:
            bucket.append(set_id)

    for entry in sets_list:
        tid = entry["id"]
        set_id = f"ja-{tid}"
        for phrase in set_aliases.get(tid, {}).get("phrases", []):
            add_alias(phrase, set_id)
        # Bare TCGdex set id as a phrase, unless it collides with an en set id.
        if tid.lower() not in {s.lower() for s in en_set_ids}:
            add_alias(tid, set_id)
        add_alias(romaji(entry["name"]), set_id)
        alias_entry = set_aliases.get(tid, {})
        if alias_entry.get("alias"):
            add_alias(alias_entry["alias"], set_id)

    # ---- cards
    cards = []
    stats = Counter()
    for entry in cards_list:
        tid = entry["id"]
        local = entry["localId"]
        set_tid = tid.rsplit("-", 1)[0]
        set_id = f"ja-{set_tid}"
        detail_path = JA_DIR / "cards" / f"{tid}.json"
        detail: dict = {}
        if detail_path.exists():
            detail = json.loads(detail_path.read_text())
        if detail.get("_missing"):
            detail = {}
        name = detail.get("name") or entry["name"]
        dex_ids = detail.get("dexId") or []
        dex = dex_ids[0] if dex_ids else None
        image = detail.get("image") or entry.get("image") or ""
        if image:
            small = f"{image}/low.png"
            large = f"{image}/high.png"
            stats["with_image"] += 1
        else:
            small = ""
            large = ""
            stats["without_image"] += 1
        # Hand-verified scan (Bulbapedia archive etc.) for a card TCGdex
        # has no art for. Applied over the empty fields, never over a
        # TCGdex image.
        override = image_overrides.get(f"ja-{tid}")
        if override and not image:
            small = large = override
            stats["with_curated_image"] += 1
        if detail:
            stats["with_detail"] += 1
        else:
            stats["detail_fallback"] += 1

        # TCGdex stores the literal string "None" as the rarity for ~2.4k
        # cards (a data-import quirk). It is not a rarity; drop it.
        rarity = detail.get("rarity") or ""
        if rarity == "None":
            rarity = ""
        species_names = [species[d] for d in dex_ids if d in species]
        species_display = " & ".join(dict.fromkeys(species_names)) if species_names else ""
        suffix = " ".join(latin_suffixes(name))
        display_species = f"{species_display} {suffix}".strip() if species_display else ""

        # English display alias.
        alias = None
        curated_card = card_aliases.get(tid, {})
        if curated_card.get("alias"):
            alias = curated_card["alias"]
        else:
            match = re.match(r"^(.+)の(.+)$", name)
            if match and dex:
                prefix, _rest = match.group(1), match.group(2)
                if prefix in trainers:
                    alias = f"{trainers[prefix]}'s {display_species}".strip()
                elif prefix in adjectives:
                    alias = f"{adjectives[prefix]} {display_species}".strip()
            if not alias and dex:
                # Adjective prefixes with no の: ひかるミュウ -> "Shining Mew",
                # わるいリザードン -> "Dark Charizard".
                for prefix, english in adjectives.items():
                    if name.startswith(prefix) and len(name) > len(prefix):
                        alias = f"{english} {display_species}".strip()
                        break
            if not alias and display_species:
                alias = display_species
        if alias:
            stats["with_alias"] += 1

        # Search tokens: alias + species + romaji + curated nicknames.
        search_tokens: list[str] = []
        for text in [alias or "", species_display, romaji(name), " ".join(curated_card.get("search", []))]:
            for token in norm_phrase(text).split():
                if len(token) >= 2 and token != "no" and token not in search_tokens:
                    search_tokens.append(token)

        category = detail.get("category") or ""
        super_map = {"Pokemon": "Pokémon", "Trainer": "Trainer", "Energy": "Energy"}
        legal = detail.get("legal") or {}

        def legality(value) -> str:
            if value is True:
                return "Legal"
            if isinstance(value, str) and value.lower() == "legal":
                return "Legal"
            return ""

        attacks = []
        for attack in detail.get("attacks") or []:
            attack_name = attack.get("name")
            if isinstance(attack_name, dict):
                attack_name = attack_name.get("ja") or attack_name.get("en")
            if attack_name:
                attacks.append(attack_name)
            if len(attacks) >= 3:
                break

        row = {
            "id": f"ja-{tid}",
            "name": name,
            "super": super_map.get(category, ""),
            "subs": [detail["stage"]] if detail.get("stage") else [],
            "hp": str(detail["hp"]) if detail.get("hp") is not None else "",
            "types": detail.get("types") or [],
            "set": set_id,
            "num": local,
            "rarity": rarity,
            "artist": detail.get("illustrator") or "",
            "dex": dex,
            "reg": detail.get("regulationMark") or "",
            "small": small,
            "large": large,
            "attacks": attacks,
            "standard": legality(legal.get("standard")),
            "expanded": legality(legal.get("expanded")),
            "lang": "ja",
        }
        if alias:
            row["alias"] = alias
        if search_tokens:
            row["search"] = search_tokens
        cards.append(row)

    # ---- curated cards + sets (cards TCGdex does not have at all)
    for curated_set in curated.get("curatedSets", []):
        if curated_set["id"] not in set_ids:
            sets.append(curated_set)
            set_ids.add(curated_set["id"])
            for phrase in ["corocoro", "corocoro comics", "corocoro comic promos"]:
                add_alias(phrase, curated_set["id"])
    for curated_card in curated.get("curatedCards", []):
        row = {k: v for k, v in curated_card.items() if k != "note"}
        override = image_overrides.get(row.get("id", ""))
        if override and not row.get("small"):
            row["small"] = row["large"] = override
        cards.append(row)
        stats["curated_cards"] += 1

    payload = {
        "game": "pokemon",
        "generatedFrom": "TCGdex /v2/ja (api.tcgdex.net)",
        "cardCount": len(cards),
        "sets": sets,
        "aliases": [
            {"phrase": phrase, "sets": set_ids}
            for phrase, set_ids in sorted(aliases.items(), key=lambda item: (-len(item[0].split()), -len(item[0]), item[0]))
        ],
        "cards": cards,
    }
    DEST.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False))
    print(f"wrote {len(cards)} cards, {len(sets)} sets to {DEST}")
    print(f"stats: {dict(stats)}")
    print(f"sets with cards: {len({c['set'] for c in cards})} / {len(sets)}")
    print(f"aliases: {len(aliases)} phrases")


if __name__ == "__main__":
    main()
