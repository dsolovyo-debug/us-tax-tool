#!/usr/bin/env python3
"""Syncs the highest-version US Tax Tool GitHub Pages ZIP from Google Drive 01 Code."""
from __future__ import annotations

import io
import json
import os
import pathlib
import re
import zipfile
from google.oauth2 import service_account
from googleapiclient.discovery import build
from googleapiclient.http import MediaIoBaseDownload

FOLDER_ID = "1QMD1o7Xmsud7i8HqzH6M2rQgtmK2q0Pt"  # 2 -- US Tax Tool / 01 Code
PATTERN = re.compile(
    r"^\d{4}-\d{2}-\d{2}_us-tax-tool_github_pages_v([\d.]+).*\.zip$",
    re.IGNORECASE,
)


def parse_version(name: str) -> tuple[int, ...]:
    m = PATTERN.match(name)
    return tuple(int(p) for p in m.group(1).split(".")) if m else (0,)


def get_drive_service():
    raw = os.environ.get("GDRIVE_SERVICE_ACCOUNT_JSON", "").strip()
    if not raw:
        raise RuntimeError("Missing GDRIVE_SERVICE_ACCOUNT_JSON secret.")
    creds = service_account.Credentials.from_service_account_info(
        json.loads(raw),
        scopes=["https://www.googleapis.com/auth/drive.readonly"],
    )
    return build("drive", "v3", credentials=creds, cache_discovery=False)


def list_folder_files(service, folder_id: str) -> list[dict]:
    items, page_token = [], None
    q = f"'{folder_id}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'"
    while True:
        resp = service.files().list(
            q=q,
            fields="nextPageToken, files(id, name, modifiedTime, mimeType)",
            pageSize=100,
            pageToken=page_token,
        ).execute()
        items.extend(resp.get("files", []))
        page_token = resp.get("nextPageToken")
        if not page_token:
            break
    return items


def download_bytes(service, file_id: str) -> bytes:
    req = service.files().get_media(fileId=file_id)
    buf = io.BytesIO()
    downloader = MediaIoBaseDownload(buf, req)
    done = False
    while not done:
        _, done = downloader.next_chunk()
    return buf.getvalue()


def main() -> int:
    repo_root = pathlib.Path(".").resolve()
    service = get_drive_service()
    files = [
        f for f in list_folder_files(service, FOLDER_ID)
        if PATTERN.match(f["name"]) and not f["mimeType"].startswith("application/vnd.google-apps.")
    ]
    if not files:
        raise RuntimeError("No matching us-tax-tool_github_pages_v*.zip found in 01 Code.")

    newest = max(files, key=lambda x: (parse_version(x["name"]), x["modifiedTime"]))
    print(f"Syncing newest GitHub Pages archive: {newest['name']}")

    raw_zip = download_bytes(service, newest["id"])
    with zipfile.ZipFile(io.BytesIO(raw_zip)) as zf:
        for member in zf.infolist():
            if member.is_dir():
                continue
            rel = member.filename.lstrip("/")
            if rel.startswith(".github/"):
                continue  # Never overwrite workflows or sync scripts
            dest = (repo_root / rel).resolve()
            dest.relative_to(repo_root)  # Guard against path traversal
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(zf.read(member.filename))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
