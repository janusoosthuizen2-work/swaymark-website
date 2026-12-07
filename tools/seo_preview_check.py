#!/usr/bin/env python3
"""Check actual HTTP routing, crawl signals and enquiry guards without submitting forms."""
import argparse
from dataclasses import dataclass
from functools import cache
import json
import re
import xml.etree.ElementTree as ET
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, build_opener

from quality_check import BASELINE_PAGES, SERVICE_PAGES, Page, page_route, tags


CANONICAL_ORIGIN = "https://swaymark.pages.dev"
VERIFICATION_FILE = "/google98ffdb49855506b9.html"
PROTECTED_PATHS = ("/hq/", "/hub/", "/app/")
SERVICE_ENQUIRIES = {"/services/web-design": "website", "/services/seo": "seo"}


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class CrawlPage(Page):
    def __init__(self, text):
        super().__init__()
        self.main_links = []
        self.in_main = False
        self.feed(text)

    def handle_starttag(self, tag, attrs):
        super().handle_starttag(tag, attrs)
        if tag == "main":
            self.in_main = True
        if self.in_main and tag == "a":
            href = dict(attrs).get("href")
            if href:
                self.main_links.append(href)

    def handle_endtag(self, tag):
        super().handle_endtag(tag)
        if tag == "main":
            self.in_main = False


@dataclass
class Response:
    status: int
    headers: dict
    text: str


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("origin", help="The Cloudflare preview or production origin")
    cli.add_argument("--baseline", action="store_true", help="Expect only the original seven marketing pages")
    cli.add_argument("--require-preview-noindex", action="store_true", help="Require the preview X-Robots-Tag")
    args = cli.parse_args()
    origin = args.origin.rstrip("/")
    parsed = urlsplit(origin)
    if parsed.scheme not in ("http", "https") or not parsed.netloc or parsed.path or parsed.query or parsed.fragment:
        cli.error("Provide an HTTP(S) origin without a path or query.")

    opener = build_opener(NoRedirects())
    opener.addheaders = [("User-Agent", "Swaymark-SEO-Preview-Check/1.0")]
    issues = []

    @cache
    def fetch(path):
        try:
            try:
                response = opener.open(origin + path, timeout=15)
            except HTTPError as error:
                response = error
            with response:
                headers = {key.lower(): value for key, value in response.headers.items()}
                return Response(response.status, headers, response.read().decode("utf-8", errors="replace"))
        except (OSError, URLError) as error:
            issues.append(f"{path}: request failed ({error})")
            return Response(0, {}, "")

    def check(condition, path, detail):
        if not condition:
            issues.append(f"{path}: {detail}")

    def redirect(path, target):
        response = fetch(path)
        location = response.headers.get("location", "")
        final = fetch(target)
        print(f"{path}  {response.status} -> {location or '(no location)'}  {final.status}")
        check(response.status in (301, 308), path, f"expected permanent redirect, got {response.status}")
        check(urljoin(origin + path, location) == origin + target, path, f"expected one redirect to {target}")
        check(final.status == 200, target, f"expected direct 200 after redirect, got {final.status}")

    def values(page, tag, attributes, attribute):
        return [item.get(attribute, "") for item in tags(page, tag, attributes)]

    def noindex(page):
        return any("noindex" in value.lower() for value in values(page, "meta", {"name": "robots"}, "content"))

    print(f"Crawling {origin}")
    source_files = BASELINE_PAGES if args.baseline else BASELINE_PAGES + SERVICE_PAGES
    routes = [page_route(path) for path in source_files]
    expected_urls = [CANONICAL_ORIGIN + path for path in routes]
    sitemap = fetch("/sitemap.xml")
    try:
        root = ET.fromstring(sitemap.text)
        urls = [location.text for location in root.findall("{*}url/{*}loc")]
        check(root.tag == "{http://www.sitemaps.org/schemas/sitemap/0.9}urlset", "/sitemap.xml", "expected sitemap URL set")
        check(sorted(urls) == sorted(expected_urls), "/sitemap.xml", "expected each canonical marketing URL once")
    except (ET.ParseError, TypeError) as error:
        urls = []
        check(False, "/sitemap.xml", f"invalid sitemap ({error})")
    check(sitemap.status == 200 and "xml" in sitemap.headers.get("content-type", ""), "/sitemap.xml", "expected direct 200 XML")
    robots = fetch("/robots.txt")
    check(robots.status == 200 and "text/plain" in robots.headers.get("content-type", ""), "/robots.txt", "expected direct 200 text")
    check(f"Sitemap: {CANONICAL_ORIGIN}/sitemap.xml" in robots.text.splitlines(), "/robots.txt", "missing canonical sitemap declaration")
    check(not re.search(r"^\s*Disallow:\s*\S", robots.text, re.I | re.M), "/robots.txt", "unexpected robots crawl restriction")
    print(f"/sitemap.xml  {sitemap.status} | {len(urls)} URLs; /robots.txt  {robots.status}")

    pages = {}
    titles = set()
    descriptions = set()
    service_images = set()
    for path, canonical in zip(routes, expected_urls):
        response = fetch(path)
        page = CrawlPage(response.text)
        pages[path] = page
        canonicals = values(page, "link", {"rel": "canonical"}, "href")
        title_match = re.findall(r"<title>(.*?)</title>", response.text, re.I | re.S)
        descriptions_found = values(page, "meta", {"name": "description"}, "content")
        check(response.status == 200, path, f"expected direct 200, got {response.status}")
        check(page.heading == 1 and len(tags(page, "main", None)) == 1, path, "expected one H1 and main landmark")
        check(canonicals == [canonical], path, f"expected canonical {canonical}")
        check(values(page, "meta", {"property": "og:url"}, "content") == [canonical], path, "wrong social URL")
        images = values(page, "meta", {"property": "og:image"}, "content")
        check(len(images) == 1 and images[0].startswith(CANONICAL_ORIGIN + "/"), path, "expected a canonical-origin social image")
        check(canonical in urls, path, "missing from sitemap")
        check(len(title_match) == 1 and bool(title_match[0].strip()), path, "missing or repeated title element")
        check(len(descriptions_found) == 1 and bool(descriptions_found[0].strip()), path, "missing or repeated description")
        for items, seen, name in ((title_match, titles, "title"), (descriptions_found, descriptions, "description")):
            if items:
                value = " ".join(items[0].split()).casefold()
                check(value not in seen, path, f"duplicate {name}")
                seen.add(value)
        check(not noindex(page), path, "marketing HTML must be indexable")
        header_noindex = "noindex" in response.headers.get("x-robots-tag", "").lower()
        if args.require_preview_noindex or origin == CANONICAL_ORIGIN:
            check(header_noindex == args.require_preview_noindex, path, "unexpected X-Robots-Tag for this environment")
        schema_types = []
        graph = []
        try:
            schema = json.loads("".join(page.scripts))
            if not isinstance(schema, dict) or schema.get("@context") != "https://schema.org":
                raise ValueError("expected a Schema.org JSON-LD object")
            graph = schema.get("@graph", [schema])
            schema_types = [item.get("@type", "") for item in graph]
            if not all(schema_types) or not schema_types:
                raise ValueError("missing structured-data types")
        except (AttributeError, TypeError, ValueError) as error:
            check(False, path, f"invalid JSON-LD ({error})")
            graph = []
        if path in SERVICE_ENQUIRIES:
            if images:
                image_path = urlsplit(images[0]).path
                check(images[0] not in service_images and image_path != "/assets/og-cover.png", path, "social image must be unique to this service")
                service_images.add(images[0])
                image = fetch(image_path)
                check(image.status == 200 and image.headers.get("content-type", "").startswith("image/"), image_path, "expected a direct 200 image")
            breadcrumb = next((item for item in graph if item.get("@type") == "BreadcrumbList"), {})
            crumbs = breadcrumb.get("itemListElement", [])
            expected_crumbs = [CANONICAL_ORIGIN + "/", CANONICAL_ORIGIN + "/services", canonical]
            valid_crumbs = isinstance(crumbs, list) and len(crumbs) == len(expected_crumbs) and all(
                isinstance(item, dict) and item.get("@type") == "ListItem"
                and item.get("position") == position and item.get("item") == href and item.get("name")
                for position, (item, href) in enumerate(zip(crumbs, expected_crumbs), start=1)
            )
            check(valid_crumbs, path, "missing or invalid breadcrumb schema")
        header = "noindex header" if header_noindex else "no index-blocking header"
        print(f"{path}  {response.status} | canonical {', '.join(canonicals) or '(none)'} | H1 {page.heading} | JSON-LD {', '.join(schema_types) or '(invalid)'} | {header}")

    for source, path in zip(source_files, routes):
        redirect("/" + source, path)
    redirect("/contact.html?service=seo", "/contact?service=seo")
    redirect("/thanks.html", "/thanks")
    redirect(VERIFICATION_FILE, VERIFICATION_FILE.removesuffix(".html"))
    verification = fetch(VERIFICATION_FILE.removesuffix(".html"))
    check(f"google-site-verification: {VERIFICATION_FILE[1:]}" in verification.text, VERIFICATION_FILE, "verification response changed")

    unknown = "swaymark-seo-check-missing-7a4bfce"
    for path in (f"/{unknown}", f"/services/{unknown}", f"/assets/{unknown}.js"):
        response = fetch(path)
        print(f"{path}  {response.status}")
        check(response.status == 404, path, f"expected real 404, got {response.status}")
        if response.status == 404:
            page = CrawlPage(response.text)
            check(noindex(page) and not tags(page, "link", {"rel": "canonical"}), path, "expected a noindex 404 page without canonical")
            check({"/", "/services", "/contact"} <= set(page.links), path, "404 recovery navigation missing")

    check({"web-design", "seo", "marketing", "maintenance", "social", "performance"} <= pages["/services"].ids, "/services", "existing service anchors must keep working")
    if not args.baseline:
        for path in ("/", "/services"):
            check(set(SERVICE_ENQUIRIES) <= set(pages[path].main_links), path, "missing contextual links to the service pages")
        for path, service in SERVICE_ENQUIRIES.items():
            other_service = set(SERVICE_ENQUIRIES) - {path}
            expected_links = other_service | {"/services", "/work#swaymark-launch", f"/contact?service={service}#project-enquiry"}
            check(expected_links <= set(pages[path].main_links), path, "missing service hub, proof, related service or enquiry link")

    for path in PROTECTED_PATHS:
        redirect(path.rstrip("/"), path)
        redirect(path + "index.html", path)
        response = fetch(path)
        check(noindex(CrawlPage(response.text)), path, "missing private shell noindex meta")
        check("noindex" in response.headers.get("x-robots-tag", "").lower(), path, "missing private shell noindex header")
        for header, expected in {"x-frame-options": "deny", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff"}.items():
            check(response.headers.get(header, "").lower() == expected, path, f"private shell {header} changed")

    for path, family in (("/assets/styles.css", "text/css"), ("/assets/logo-mark.webp", "image/"), ("/assets/script.js", "javascript"), ("/assets/enquiry-sync.js", "javascript"), ("/hq/app.js", "javascript"), ("/hub/app.js", "javascript"), ("/app/secure.js", "javascript")):
        response = fetch(path)
        check(response.status == 200 and family in response.headers.get("content-type", ""), path, "expected direct 200 asset with correct content type")

    contact = pages["/contact"]
    enquiry = [form for form in tags(contact, "form", None) if "data-enquiry-form" in form]
    check(len(enquiry) == 1 and "hidden" in enquiry[0] and not enquiry[0].get("action"), "/contact", "expected a JavaScript-only HQ form without a native delivery action")
    check("formsubmit.co" not in fetch("/contact").text.lower() and not tags(contact, "input", {"name": "_next"}), "/contact", "obsolete form handoff present")
    check("mailto:swaymark.studio@gmail.com" in contact.links and any("data-enquiry-fallback" in attrs for _, attrs in contact.tags), "/contact", "direct contact fallback missing")
    check("project-enquiry" in contact.ids, "/contact", "form destination anchor missing")
    for service in SERVICE_ENQUIRIES.values():
        path = f"/contact?service={service}"
        response = fetch(path)
        check(response.status == 200 and bool(tags(CrawlPage(response.text), "option", {"data-service": service})), path, "query-prefill option missing")
    thanks = fetch("/thanks")
    check(thanks.status == 200 and noindex(CrawlPage(thanks.text)) and "data-enquiry-unconfirmed" in thanks.text and "data-enquiry-received" in thanks.text, "/thanks", "expected noindex confirmation with a neutral direct-visit state")
    api = fetch("/api/enquiry")
    print(f"GET /api/enquiry  {api.status}")
    check(api.status == 405 and "application/json" in api.headers.get("content-type", ""), "/api/enquiry", "GET should be rejected by the enquiry endpoint")
    check("no-store" in api.headers.get("cache-control", ""), "/api/enquiry", "API cache guard changed")

    if issues:
        print("\nFAIL:", *issues, sep="\n- ")
        raise SystemExit(1)
    print(f"\nPASS: {len(routes)} marketing pages; sitemap, true 404s, redirect hops, private shells, assets and enquiry route. No forms were submitted.")


if __name__ == "__main__":
    main()
