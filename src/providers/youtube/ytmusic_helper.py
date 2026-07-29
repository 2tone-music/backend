#!/usr/bin/env python3
import json
import os
import re
import sys
from urllib.request import Request, urlopen


CHANNEL_ID_RE = re.compile(r"UC[A-Za-z0-9_-]{22}")
CHANNEL_ID_PATTERNS = [
    re.compile(r'"channelId"\s*:\s*"(UC[A-Za-z0-9_-]{22})"'),
    re.compile(r'"externalId"\s*:\s*"(UC[A-Za-z0-9_-]{22})"'),
    re.compile(r'"browseId"\s*:\s*"(UC[A-Za-z0-9_-]{22})"'),
    re.compile(r"(?:youtube\.com|music\.youtube\.com)/channel/(UC[A-Za-z0-9_-]{22})"),
]
AVATAR_PATTERN = re.compile(r'"avatar"\s*:\s*\{"thumbnails"\s*:\s*(\[[^\]]+\])')


def normalize_handle(value: str) -> str:
    value = (value or "").strip()
    return value if value.startswith("@") else f"@{value}"


def channel_id_from_music_handle(handle: str):
    return channel_id_from_handle_url(f"https://music.youtube.com/{normalize_handle(handle)}")


def channel_id_from_youtube_handle(handle: str):
    return channel_id_from_handle_url(f"https://www.youtube.com/{normalize_handle(handle)}")


def channel_id_from_handle_url(url: str):
    body = fetch_html(url)
    if body is None:
        return None
    for pattern in CHANNEL_ID_PATTERNS:
        match = pattern.search(body)
        if match:
            return match.group(1)
    match = CHANNEL_ID_RE.search(body)
    return match.group(0) if match else None


def fetch_html(url: str):
    request = Request(
        url,
        headers={
            "Accept": "text/html,application/xhtml+xml",
            "User-Agent": "Mozilla/5.0 (compatible; 2tone-catalog-resolver/1.0)",
        },
    )
    try:
        with urlopen(request, timeout=10) as response:
            return response.read().decode("utf-8", errors="ignore")
    except Exception:
        return None


def channel_avatar(channel_id: str):
    body = fetch_html(f"https://www.youtube.com/channel/{channel_id}")
    if body is None:
        return None
    match = AVATAR_PATTERN.search(body)
    if not match:
        return None
    try:
        thumbnails = json.loads(match.group(1))
    except Exception:
        return None
    return thumbnails if thumbnails else None


def normalize_match_value(value) -> str:
    return (value or "").strip().casefold()


def verified_artist_id(yt, browse_id: str | None):
    if not browse_id:
        return None
    try:
        yt.get_artist(browse_id)
    except Exception:
        return None
    return browse_id


def resolve_artist_name(yt, name: str | None):
    if not name:
        return None
    target = normalize_match_value(name)
    if not target:
        return None
    results = yt.search(name, filter="artists", limit=10, ignore_spelling=True)
    for item in results:
        item_name = item.get("artist") or item.get("title")
        if normalize_match_value(item_name) != target:
            continue
        artist_id = verified_artist_id(yt, item.get("browseId"))
        if artist_id:
            return artist_id
    return None


def resolve_user_artist_ref(yt, channel_id: str | None):
    if not channel_id:
        return None
    try:
        user = yt.get_user(channel_id)
    except Exception:
        return None

    refs = []
    for video in user.get("videos", {}).get("results", []):
        refs.extend(video.get("artists", []))

    for ref in refs:
        ref_id = ref.get("id")
        if ref_id == channel_id:
            return ref_id

    for ref in refs:
        artist_id = verified_artist_id(yt, ref.get("id"))
        if artist_id:
            return artist_id

    return None


def user_to_artist(user, channel_id: str):
    videos = user.get("videos", {}).get("results", [])
    return {
        "name": user.get("name"),
        "channelId": channel_id,
        "thumbnails": user.get("thumbnails") or channel_avatar(channel_id),
        "songs": {
            "results": [
                video for video in videos
                if video.get("videoId")
            ]
        },
    }


def get_artist_or_user(yt, channel_id: str):
    try:
        return yt.get_artist(channel_id)
    except Exception as exc:
        if "musicImmersiveHeaderRenderer" not in str(exc):
            raise
        user = yt.get_user(channel_id)
        return user_to_artist(user, channel_id)


def page_cursor(value):
    try:
        offset = int(value or 0)
    except Exception:
        return 0
    return offset if offset > 0 else 0


def page_limit(value):
    try:
        limit = int(value or 20)
    except Exception:
        return 20
    return min(max(limit, 1), 100)


def get_artist_tracks_page(yt, channel_id: str, cursor=None, limit=None):
    offset = page_cursor(cursor)
    size = page_limit(limit)
    try:
        artist = yt.get_artist(channel_id)
        videos = artist.get("songs", {}).get("results", [])
    except Exception as exc:
        if "musicImmersiveHeaderRenderer" not in str(exc):
            raise
        user = yt.get_user(channel_id)
        videos_section = user.get("videos", {})
        videos = list(videos_section.get("results", []))
        params = videos_section.get("params")
        if params:
            videos.extend(yt.get_user_videos(channel_id, params))

    videos = [video for video in videos if video.get("videoId")]
    page = videos[offset:offset + size]
    next_offset = offset + size
    return {
        "results": page,
        "nextCursor": str(next_offset) if next_offset < len(videos) else None,
    }


def profile_artist_names(item):
    names = []
    for key in ("title", "artist", "name"):
        value = item.get(key)
        if value and not str(value).strip().startswith("@"):
            names.append(value)
    return names


def resolve_artist_handle(yt, handle: str):
    normalized = normalize_handle(handle)
    target = normalize_match_value(normalized)
    try:
        results = yt.search(normalized, filter="profiles", limit=10, ignore_spelling=True)
    except Exception:
        results = []
    exact_matches = [item for item in results if normalize_match_value(item.get("name")) == target]
    for item in exact_matches:
        artist_id = verified_artist_id(yt, item.get("browseId"))
        if artist_id:
            return artist_id
        artist_id = resolve_user_artist_ref(yt, item.get("browseId"))
        if artist_id:
            return artist_id
        for name in profile_artist_names(item):
            artist_id = resolve_artist_name(yt, name)
            if artist_id:
                return artist_id
    artist_id = resolve_user_artist_ref(
        yt,
        channel_id_from_music_handle(normalized) or channel_id_from_youtube_handle(normalized),
    )
    if artist_id:
        return artist_id
    return None


def main() -> int:
    try:
        from ytmusicapi import YTMusic
    except Exception as exc:
        sys.stderr.write(f"ytmusicapi import failed: {exc}\n")
        sys.stderr.flush()
        return 1

    language = os.environ.get("YT_MUSIC_LANGUAGE", "en")
    location = os.environ.get("YT_MUSIC_LOCATION", "US")
    try:
        yt = YTMusic(language=language, location=location)
    except TypeError:
        yt = YTMusic()

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception as exc:
            sys.stdout.write(json.dumps({"id": None, "ok": False, "error": f"bad request: {exc}"}) + "\n")
            sys.stdout.flush()
            continue

        rid = req.get("id")
        op = req.get("op")
        args = req.get("args") or {}
        try:
            if op == "search":
                data = yt.search(
                    args["query"],
                    filter=args.get("filter"),
                    limit=args.get("limit", 20),
                    ignore_spelling=args.get("ignore_spelling", False),
                )
            elif op == "get_album":
                data = yt.get_album(args["browseId"])
            elif op == "get_artist":
                data = get_artist_or_user(yt, args["channelId"])
            elif op == "get_artist_tracks":
                data = get_artist_tracks_page(
                    yt,
                    args["channelId"],
                    args.get("cursor"),
                    args.get("limit"),
                )
            elif op == "resolve_artist_handle":
                data = {"channelId": resolve_artist_handle(yt, args["handle"])}
            else:
                raise ValueError(f"unknown op: {op}")
            sys.stdout.write(json.dumps({"id": rid, "ok": True, "data": data}) + "\n")
        except Exception as exc:
            sys.stdout.write(json.dumps({"id": rid, "ok": False, "error": str(exc)}) + "\n")
        sys.stdout.flush()

    return 0


if __name__ == "__main__":
    sys.exit(main())
