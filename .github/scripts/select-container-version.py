import base64
import json
import os
import re
import sys
from datetime import datetime
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urljoin
from urllib.request import HTTPRedirectHandler, Request, build_opener
from zoneinfo import ZoneInfo

VERSION = re.compile(r"(?!0000)[0-9]{4}\.(?:0[1-9]|1[0-2])\.[1-9][0-9]*")


class VersionError(Exception):
    pass


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def image_tags(image, actor, password):
    host, repository = image.split("/", 1)
    origin = f"https://{host}"
    tags_url = f"{origin}/v2/{repository}/tags/list"
    opener = build_opener(NoRedirect())

    def request(url, authorization):
        return opener.open(Request(url, headers={"Authorization": authorization}), timeout=20)

    credentials = base64.b64encode(f"{actor}:{password}".encode()).decode()
    query = urlencode({"service": host, "scope": f"repository:{repository}:pull,push"})
    with request(f"{origin}/token?{query}", f"Basic {credentials}") as response:
        token = json.load(response)["token"]
    if not isinstance(token, str) or not token:
        raise VersionError("GHCR returned no registry token")

    tags = set()
    next_page = f"{tags_url}?n=100"
    visited = set()
    while next_page:
        if next_page in visited:
            raise VersionError("GHCR returned a repeated tag page")
        visited.add(next_page)
        try:
            with request(next_page, f"Bearer {token}") as response:
                payload = json.load(response)
                link = response.headers.get("Link")
        except HTTPError as error:
            # Only a registry-level NAME_UNKNOWN on the first authenticated
            # page means the image has never been pushed.
            if error.code == 404 and len(visited) == 1:
                errors = json.load(error)["errors"]
                if [entry["code"] for entry in errors] == ["NAME_UNKNOWN"]:
                    return set()
            raise

        page_tags = payload["tags"]
        if payload["name"] != repository or (
            page_tags is not None
            and (not isinstance(page_tags, list) or not all(isinstance(tag, str) for tag in page_tags))
        ):
            raise VersionError("GHCR returned an invalid tag listing")
        tags.update(page_tags or [])

        if not link:
            break
        match = re.fullmatch(r'<([^<>]+)>;\s*rel="next"', link)
        if not match:
            raise VersionError("GHCR returned an unexpected pagination link")
        next_page = urljoin(next_page, match[1])
        if not next_page.startswith(f"{tags_url}?") or "#" in next_page:
            raise VersionError("GHCR pagination left the image tag endpoint")
    return tags


def select_version(requested, month, revision, tags):
    prefix = f"{month}."
    if requested:
        version = requested
    else:
        patches = (
            int(tag[len(prefix):])
            for tag in tags
            if tag.startswith(prefix) and VERSION.fullmatch(tag)
        )
        version = f"{prefix}{max(patches, default=0) + 1}"

    companion = f"{version}-{revision[:7]}"
    if len(companion) > 128:
        raise VersionError("Version is too long for the SHA companion tag")
    if version in tags or companion in tags:
        raise VersionError(f"Version {version} already has a target tag in GHCR")
    return version, companion


def main():
    requested = os.environ["REQUESTED_VERSION"]
    if requested and (len(requested) > 120 or not VERSION.fullmatch(requested)):
        raise VersionError("Version must be YYYY.MM.<positive integer> without leading patch zeros")

    revision = os.environ["GITHUB_SHA"]
    if not re.fullmatch(r"[a-f0-9]{40}", revision):
        raise VersionError("Invalid Git revision")
    tags = image_tags(os.environ["IMAGE"], os.environ["GITHUB_ACTOR"], os.environ["GHCR_TOKEN"])
    month = datetime.now(ZoneInfo("Asia/Shanghai")).strftime("%Y.%m")
    version, companion = select_version(requested, month, revision, tags)
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        print(f"version={version}\nrevision_tag={companion}", file=output)


if __name__ == "__main__":
    try:
        main()
    except HTTPError as error:
        sys.exit(f"GHCR version discovery failed with HTTP {error.code}")
    except (TimeoutError, URLError):
        sys.exit("GHCR version discovery could not reach the registry")
    except VersionError as error:
        sys.exit(str(error))
    except (KeyError, TypeError, ValueError):
        sys.exit("Invalid GHCR response or workflow configuration")
