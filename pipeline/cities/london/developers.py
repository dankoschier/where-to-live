"""London developments named by the companies that build or let them, read from their own websites.

Planning records don't say who built a block, so this step reads each company's site index (sitemap), opens its
development pages, and takes a name and a position from each: coordinates if the page has them, else its most
frequent valid London postcode. Positions that recur on most of a company's pages (a head office in the footer, one
map pin for a whole estate) are ignored. cities.london.new_homes then names the planning records each one matches, and adds the rest
as points of their own. Config (`developers` in config.yaml):

    developers:
      - company: Berkeley Group
        kind: developer                 # developer (homes for sale) or landlord (homes let by the company)
        sitemap: https://...            # a sitemap or sitemap index
        pages: /developments/london/    # regex a development page's URL matches
        group: /development/([^/]+/[^/]+)/   # optional: one page per match of this regex (building, not flat)
        brands: [St George, St James]   # optional: the brand a page names most often, shown instead of the company
        name: slug                      # optional: name from the URL's last part (default: the page title)
        prefix: "Uncle "                # optional: put before the name
        max: 150                        # optional page cap

Pages are cached in data/london/raw/developers/<company>/, so reruns don't fetch again. Robots.txt is respected.
Writes interim developers.parquet: company, brand, kind, name, url, lon, lat (WGS84), how it was placed.
"""

from __future__ import annotations

import collections
import gzip
import hashlib
import html
import re
import time
import urllib.robotparser
from urllib.parse import urlparse

import geopandas as gpd
import pandas as pd
import requests

from homemap.util import CRS, INTERIM, RAW, WGS84, load_config, log

from cities.london.metrics.housing import load_postcodes

L = log("developers")

HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; where-to-live map of London homes)"}
POSTCODE = re.compile(r"\b([A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2})\b")
LATLON = re.compile(r"""["']?lat(?:itude)?["']?\s*[:=]\s*["']?(51\.\d{3,})["']?\s*,\s*["']?(?:lng|lon|long|longitude)["']?\s*[:=]\s*["']?(-?0\.\d{3,})""", re.I)
FOOTER_SHARE = 0.4
DELAY_S = 0.7


def slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


class Fetcher:
    """GETs with a disk cache, a polite delay, and each site's robots.txt."""

    def __init__(self, company: str):
        self.dir = RAW / "developers" / slug(company)
        self.dir.mkdir(parents=True, exist_ok=True)
        self.robots: dict[str, urllib.robotparser.RobotFileParser] = {}

    def allowed(self, url: str) -> bool:
        host = urlparse(url).netloc
        if host not in self.robots:
            rp = urllib.robotparser.RobotFileParser()
            try:
                r = requests.get(f"https://{host}/robots.txt", headers=HEADERS, timeout=30)
                rp.parse(r.text.splitlines() if r.ok else [])
            except requests.RequestException:
                rp.parse([])
            self.robots[host] = rp
        return self.robots[host].can_fetch(HEADERS["User-Agent"], url)

    def get(self, url: str) -> str | None:
        path = self.dir / (hashlib.sha1(url.encode()).hexdigest()[:16] + ".html")
        if path.exists():
            return path.read_text(errors="ignore")
        if not self.allowed(url):
            L.warning("robots.txt disallows %s", url)
            return None
        time.sleep(DELAY_S)
        try:
            r = requests.get(url, headers=HEADERS, timeout=45)
        except requests.RequestException as e:
            L.warning("%s: %s", url, e)
            return None
        if not r.ok:
            L.warning("%s: HTTP %s", url, r.status_code)
            return None
        body = r.content
        text = (gzip.decompress(body) if body[:2] == b"\x1f\x8b" else body).decode(r.encoding or "utf-8", errors="ignore")
        path.write_text(text)
        return text


def sitemap_urls(f: Fetcher, url: str, depth: int = 0) -> list[str]:
    text = f.get(url) or ""
    locs = [html.unescape(u) for u in re.findall(r"<loc>\s*([^<\s]+)\s*</loc>", text)]
    if "<sitemapindex" in text and depth < 2:
        return [u for sm in locs for u in sitemap_urls(f, sm, depth + 1)]
    return locs


def slug_name(url: str) -> str:
    return urlparse(url).path.rstrip("/").rsplit("/", 1)[-1].replace("-", " ").title()


def page_name(text: str, url: str, mode: str = "title") -> str:
    """og:title, else <title>, without the site's name or lettings words; or the URL's last part."""
    if mode == "slug":
        return slug_name(url)
    m = re.search(r'<meta[^>]+property=["\']og:title["\'][^>]+content=["\']([^"\']+)', text, re.I) or re.search(r"<title[^>]*>([^<]+)", text, re.I)
    name = html.unescape(m.group(1)).strip() if m else ""
    name = re.split(r"\s+[|–—]\s+|\s+-\s+|:\s", name)[0].strip()
    name = re.sub(r"^(new homes|apartments|flats|to rent|rent a new home)( (in|at|for sale in))?\s+", "", name, flags=re.I)
    name = re.sub(r"\s+in London$", "", name).strip()
    return name if name and len(name) <= 60 else slug_name(url)


def visible(text: str) -> str:
    text = re.sub(r"<(script|style)\b.*?</\1>", " ", text, flags=re.S | re.I)
    return html.unescape(re.sub(r"<[^>]+>", " ", text))


def main():
    sources = load_config()["developers"]
    pc = load_postcodes().set_index("key")
    rows = []
    for src in sources:
        f = Fetcher(src["company"])
        urls = [u for u in sitemap_urls(f, src["sitemap"]) if re.search(src["pages"], u)]
        if src.get("group"):
            seen: dict[str, str] = {}
            for u in urls:
                m = re.search(src["group"], u)
                if m and m.group(1) not in seen:
                    seen[m.group(1)] = u
            urls = list(seen.values())
        urls = sorted(set(urls))[: src.get("max", 150)]
        pages = []
        for u in urls:
            text = f.get(u)
            if not text:
                continue
            body = visible(text)
            codes = [c.replace(" ", "") for c in POSTCODE.findall(body.upper())]
            codes = [c for c in codes if c in pc.index]
            ll = LATLON.search(text)
            brand_counts = {b: len(re.findall(re.escape(b), body)) for b in src.get("brands", [])}
            brand = max(brand_counts, key=brand_counts.get) if brand_counts and max(brand_counts.values()) else None
            name = page_name(text, u, src.get("name", "title"))
            if src.get("group"):  # a flat's page ("844 Collyer"): the building's name
                name = re.sub(r"^\d+\s+", "", name)
            name = src.get("prefix", "") + name
            pages.append({"url": u, "name": name, "codes": collections.Counter(codes), "ll": ll, "brand": brand})
        # a position on many of this company's pages is its office, a footer or one pin for an estate, not the building
        common = collections.Counter(c for p in pages for c in p["codes"])
        footer = {c for c, n in common.items() if len(pages) >= 5 and n >= FOOTER_SHARE * len(pages)}
        pins = collections.Counter(p["ll"].groups() for p in pages if p["ll"])
        for p in pages:
            if p["ll"] and len(pages) >= 5 and pins[p["ll"].groups()] >= FOOTER_SHARE * len(pages):
                p["ll"] = None
        placed = 0
        for p in pages:
            lon = lat = None
            how = None
            if p["ll"]:
                lat, lon, how = float(p["ll"].group(1)), float(p["ll"].group(2)), "coordinates"
            else:
                codes = [(c, n) for c, n in p["codes"].most_common() if c not in footer]
                if codes:
                    x, y = pc.loc[codes[0][0], ["x", "y"]]
                    pt = gpd.GeoSeries(gpd.points_from_xy([x], [y]), crs=CRS).to_crs(WGS84).iloc[0]
                    lon, lat, how = pt.x, pt.y, f"postcode {codes[0][0]}"
            if lon is None:
                continue
            placed += 1
            rows.append({"company": src["company"], "brand": p["brand"] or src["company"], "kind": src["kind"], "name": p["name"], "url": p["url"], "lon": lon, "lat": lat, "how": how})
        L.info("%s: %d pages, %d placed in London", src["company"], len(pages), placed)
    df = pd.DataFrame(rows)
    df = df[df.lon.between(-0.52, 0.34) & df.lat.between(51.28, 51.70)]
    df = df.drop_duplicates(subset=["company", "name"]).reset_index(drop=True)
    df.to_parquet(INTERIM / "developers.parquet")
    L.info("%d named developments: %s", len(df), df.groupby("company").size().to_dict())


if __name__ == "__main__":
    main()
