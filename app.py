"""
Binh Khuong Co., Ltd. — Gallery & Featured Showcase Backend (Cloudflare R2 / AWS S3)
Single source of truth: index.html manages uploads/edits/deletions; thu-vien.html reads the exact same synced gallery.
"""

from __future__ import annotations

import io
import json
import os
import re
import secrets
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import boto3
from botocore.config import Config as BotoConfig
from botocore.exceptions import BotoCoreError, ClientError
from dotenv import load_dotenv
from flask import Flask, jsonify, request, send_from_directory
from flask_cors import CORS
from PIL import Image, UnidentifiedImageError

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent

# =============================================================================
# CONFIGURATION
# =============================================================================
S3_BUCKET_NAME = os.getenv("S3_BUCKET_NAME", "").strip()
AWS_REGION = os.getenv("AWS_REGION", "auto").strip() or "auto"
AWS_ACCESS_KEY_ID = os.getenv("AWS_ACCESS_KEY_ID", "").strip()
AWS_SECRET_ACCESS_KEY = os.getenv("AWS_SECRET_ACCESS_KEY", "").strip()
S3_ENDPOINT_URL = os.getenv("S3_ENDPOINT_URL", "").strip() or None
S3_PUBLIC_BASE_URL = os.getenv("S3_PUBLIC_BASE_URL", "").strip().rstrip("/")
S3_KEY_PREFIX = os.getenv("S3_KEY_PREFIX", "binhkhuong/gallery").strip("/")
S3_MANIFEST_KEY = os.getenv("S3_MANIFEST_KEY", f"{S3_KEY_PREFIX}/gallery-layout.json").strip("/")
S3_USE_PRESIGNED_URL = os.getenv("S3_USE_PRESIGNED_URL", "false").lower() == "true"
S3_PRESIGNED_EXPIRES = int(os.getenv("S3_PRESIGNED_EXPIRES", "3600"))
S3_OBJECT_ACL = os.getenv("S3_OBJECT_ACL", "").strip()

GALLERY_ADMIN_TOKEN = os.getenv("GALLERY_ADMIN_TOKEN", "").strip()
MAX_UPLOAD_MB = int(os.getenv("MAX_UPLOAD_MB", "10"))
MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024
MAX_VIDEO_UPLOAD_MB = int(os.getenv("MAX_VIDEO_UPLOAD_MB", "50"))
MAX_VIDEO_UPLOAD_BYTES = MAX_VIDEO_UPLOAD_MB * 1024 * 1024

ALLOWED_PAGES = {"index", "thu-vien"}
ALLOWED_SPANS = {"1x1", "2x1", "1x2", "2x2"}
ALLOWED_ASPECTS = {"4/3", "16/9", "1/1", "3/4"}
ALLOWED_GAPS = {"10", "18", "28"}
FEATURED_SLOT_COUNT = 4  # Slot 0 = Video, Slots 1..3 = 3 Featured Images

CATEGORY_LABELS: dict[str, str] = {
    "cambodia": "Tuyến Campuchia",
    "trucks": "Đội xe vận tải",
    "fleet": "Đội sà lan",
    "port": "Cảng biển & Xếp dỡ",
    "ops247": "Vận hành 24/7",
}

FORMAT_TO_MIME_EXT: dict[str, tuple[str, str]] = {
    "JPEG": ("image/jpeg", "jpg"),
    "PNG": ("image/png", "png"),
    "WEBP": ("image/webp", "webp"),
}

VIDEO_EXT_TO_MIME: dict[str, str] = {
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
}

app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = max(MAX_UPLOAD_BYTES * 10, MAX_VIDEO_UPLOAD_BYTES + 5 * 1024 * 1024)
CORS(app, resources={r"/api/*": {"origins": "*"}})


# =============================================================================
# S3 / R2 CLIENT & MANIFEST HELPERS
# =============================================================================
def create_s3_client():
    if not S3_BUCKET_NAME:
        return None
    client_kwargs: dict[str, Any] = {
        "region_name": AWS_REGION,
        "config": BotoConfig(signature_version="s3v4"),
    }
    if AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY:
        client_kwargs["aws_access_key_id"] = AWS_ACCESS_KEY_ID
        client_kwargs["aws_secret_access_key"] = AWS_SECRET_ACCESS_KEY
    if S3_ENDPOINT_URL:
        client_kwargs["endpoint_url"] = S3_ENDPOINT_URL
    return boto3.client("s3", **client_kwargs)


s3_client = create_s3_client()


def ensure_s3_ready() -> tuple[bool, str | None]:
    if s3_client is None or not S3_BUCKET_NAME:
        return (
            False,
            "Chưa cấu hình S3_BUCKET_NAME trong file .env. Vui lòng thiết lập thông tin bucket và khởi động lại server.",
        )
    return True, None


def build_media_url(s3_key: str) -> str:
    """Resolve either a public/CDN URL or a presigned GET URL for an object key."""
    if S3_USE_PRESIGNED_URL and s3_client is not None:
        return s3_client.generate_presigned_url(
            "get_object",
            Params={"Bucket": S3_BUCKET_NAME, "Key": s3_key},
            ExpiresIn=S3_PRESIGNED_EXPIRES,
        )
    if S3_PUBLIC_BASE_URL:
        return f"{S3_PUBLIC_BASE_URL}/{s3_key}"
    if S3_ENDPOINT_URL:
        return f"{S3_ENDPOINT_URL.rstrip('/')}/{S3_BUCKET_NAME}/{s3_key}"
    return f"https://{S3_BUCKET_NAME}.s3.{AWS_REGION}.amazonaws.com/{s3_key}"


def default_featured_slot(slot_index: int) -> dict[str, Any]:
    if slot_index == 0:
        return {
            "slot": 0,
            "type": "video",
            "src": "",
            "videoSrc": "",
            "s3Key": "",
            "tag": "Video tiêu biểu",
            "title": "Video thực tế đội tàu & cảng biển",
            "caption": "Ghi hình thực tế hoạt động vận tải đường thủy nội địa và tuyến Campuchia.",
        }
    return {
        "slot": slot_index,
        "type": "image",
        "src": "",
        "videoSrc": "",
        "s3Key": "",
        "tag": f"Hình ảnh tiêu biểu #{slot_index}",
        "title": f"Hình ảnh hoạt động tiêu biểu #{slot_index}",
        "caption": "Ghi nhận thực tế năng lực khai thác đội tàu, đội xe và cảng biển Bình Khương.",
    }


def default_featured_slots() -> list[dict[str, Any]]:
    return [default_featured_slot(i) for i in range(FEATURED_SLOT_COUNT)]


def default_manifest() -> dict[str, Any]:
    return {
        "version": 3,
        "updatedAt": None,
        "featured": default_featured_slots(),
        "pages": {
            "index": {
                "settings": {"columns": 4, "aspectRatio": "4/3", "gap": "18"},
                "items": [],
            },
            "thu-vien": {
                "settings": {"columns": 4, "aspectRatio": "4/3", "gap": "18"},
                "items": [],
            },
        },
    }


def normalize_manifest(data: Any) -> dict[str, Any]:
    if not isinstance(data, dict):
        return default_manifest()

    manifest = dict(data)
    pages = manifest.setdefault("pages", {})
    index_state = pages.get("index")
    if not isinstance(index_state, dict):
        index_state = {"settings": {"columns": 4, "aspectRatio": "4/3", "gap": "18"}, "items": []}
    if not isinstance(index_state.get("items"), list):
        index_state["items"] = []
    index_state["settings"] = validate_layout_settings(index_state.get("settings"))

    # Keep index as the single canonical source of truth for both index & thu-vien
    pages["index"] = index_state
    pages["thu-vien"] = {
        "settings": dict(index_state["settings"]),
        "items": list(index_state["items"]),
    }

    raw_featured = manifest.get("featured")
    normalized_featured: list[dict[str, Any]] = []
    for i in range(FEATURED_SLOT_COUNT):
        base = default_featured_slot(i)
        if isinstance(raw_featured, list) and i < len(raw_featured) and isinstance(raw_featured[i], dict):
            incoming = raw_featured[i]
            base["src"] = str(incoming.get("src", "")).strip()
            base["videoSrc"] = str(incoming.get("videoSrc", "")).strip()
            base["s3Key"] = str(incoming.get("s3Key", "")).strip()
            base["tag"] = sanitize_title(str(incoming.get("tag", "")), base["tag"])
            base["title"] = sanitize_title(str(incoming.get("title", "")), base["title"])
            base["caption"] = sanitize_title(str(incoming.get("caption", "")), base["caption"])
            if incoming.get("uploadedAt"):
                base["uploadedAt"] = str(incoming["uploadedAt"])
        normalized_featured.append(base)
    manifest["featured"] = normalized_featured
    manifest["version"] = 3
    return manifest


def load_manifest_from_s3() -> dict[str, Any]:
    ready, err = ensure_s3_ready()
    if not ready:
        raise RuntimeError(err)
    try:
        response = s3_client.get_object(Bucket=S3_BUCKET_NAME, Key=S3_MANIFEST_KEY)
        raw_bytes = response["Body"].read()
        data = json.loads(raw_bytes.decode("utf-8"))
        return normalize_manifest(data)
    except ClientError as exc:
        error_code = exc.response.get("Error", {}).get("Code", "")
        if error_code in ("NoSuchKey", "404", "NotFound"):
            return default_manifest()
        raise


def save_manifest_to_s3(manifest: dict[str, Any]) -> None:
    ready, err = ensure_s3_ready()
    if not ready:
        raise RuntimeError(err)
    normalized = normalize_manifest(manifest)
    normalized["updatedAt"] = datetime.now(timezone.utc).isoformat()
    payload = json.dumps(normalized, ensure_ascii=False, indent=2).encode("utf-8")
    s3_client.put_object(
        Bucket=S3_BUCKET_NAME,
        Key=S3_MANIFEST_KEY,
        Body=payload,
        ContentType="application/json; charset=utf-8",
        CacheControl="no-cache",
    )


def resolve_page_items(items: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    if not isinstance(items, list):
        return []
    resolved: list[dict[str, Any]] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        copied = dict(item)
        s3_key = (copied.get("s3Key") or "").strip()
        if s3_key and s3_client is not None:
            copied["src"] = build_media_url(s3_key)
        resolved.append(copied)
    return resolved


def resolve_featured_slots(slots: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    if not isinstance(slots, list):
        return default_featured_slots()
    resolved: list[dict[str, Any]] = []
    for i in range(FEATURED_SLOT_COUNT):
        slot = dict(slots[i]) if i < len(slots) and isinstance(slots[i], dict) else default_featured_slot(i)
        s3_key = (slot.get("s3Key") or "").strip()
        if s3_key and s3_client is not None:
            fresh_url = build_media_url(s3_key)
            if slot.get("type") == "video":
                slot["videoSrc"] = fresh_url
            else:
                slot["src"] = fresh_url
        resolved.append(slot)
    return resolved


# =============================================================================
# VALIDATION & STORAGE UPLOAD HELPERS
# =============================================================================
def validate_image_bytes(raw_bytes: bytes) -> tuple[str, str, int, int]:
    if not raw_bytes:
        raise ValueError("File tải lên trống.")
    if len(raw_bytes) > MAX_UPLOAD_BYTES:
        raise ValueError(f"Dung lượng ảnh vượt quá giới hạn {MAX_UPLOAD_MB} MB.")

    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            img.verify()
        with Image.open(io.BytesIO(raw_bytes)) as img:
            img_format = (img.format or "").upper()
            width, height = img.size
    except (UnidentifiedImageError, OSError) as exc:
        raise ValueError("File không phải định dạng ảnh hợp lệ (chỉ hỗ trợ JPG, PNG, WebP).") from exc

    if img_format not in FORMAT_TO_MIME_EXT:
        raise ValueError(f"Định dạng ảnh {img_format} không được hỗ trợ. Vui lòng dùng JPG, PNG hoặc WebP.")

    mime_type, ext = FORMAT_TO_MIME_EXT[img_format]
    return mime_type, ext, width, height


def validate_video_bytes(raw_bytes: bytes, filename: str) -> tuple[str, str]:
    if not raw_bytes:
        raise ValueError("File video trống.")
    if len(raw_bytes) > MAX_VIDEO_UPLOAD_BYTES:
        raise ValueError(f"Dung lượng video vượt quá giới hạn {MAX_VIDEO_UPLOAD_MB} MB.")

    ext = Path(filename or "").suffix.lower()
    if ext not in VIDEO_EXT_TO_MIME:
        raise ValueError("Định dạng video không được hỗ trợ. Vui lòng dùng MP4, WebM hoặc MOV.")

    # Basic container signature check
    header = raw_bytes[:16]
    is_mp4_mov = len(header) >= 12 and header[4:8] in (b"ftyp", b"moov", b"mdat", b"wide")
    is_webm = header.startswith(b"\x1a\x45\xdf\xa3")
    if ext in (".mp4", ".mov") and not is_mp4_mov:
        raise ValueError("File video MP4/MOV không hợp lệ hoặc bị hỏng.")
    if ext == ".webm" and not is_webm:
        raise ValueError("File video WebM không hợp lệ hoặc bị hỏng.")

    return VIDEO_EXT_TO_MIME[ext], ext.lstrip(".")


def sanitize_title(raw_title: str, fallback: str) -> str:
    cleaned = re.sub(r"\s+", " ", (raw_title or "").strip())
    return cleaned[:220] if cleaned else fallback


def is_authorized() -> bool:
    if not GALLERY_ADMIN_TOKEN:
        return True
    provided = request.headers.get("X-Admin-Token", "").strip()
    return bool(provided) and secrets.compare_digest(provided, GALLERY_ADMIN_TOKEN)


def require_admin():
    if not is_authorized():
        return jsonify({"ok": False, "error": "Mã quản trị (Admin Token) không hợp lệ hoặc bị thiếu."}), 401
    return None


def validate_layout_settings(raw_settings: dict[str, Any] | None) -> dict[str, Any]:
    raw_settings = raw_settings or {}
    try:
        columns = int(raw_settings.get("columns", 4))
    except (TypeError, ValueError):
        columns = 4
    columns = max(2, min(columns, 5))

    aspect_ratio = str(raw_settings.get("aspectRatio", "4/3"))
    if aspect_ratio not in ALLOWED_ASPECTS:
        aspect_ratio = "4/3"

    gap = str(raw_settings.get("gap", "18"))
    if gap not in ALLOWED_GAPS:
        gap = "18"

    return {
        "columns": columns,
        "aspectRatio": aspect_ratio,
        "gap": gap,
    }


def sanitize_item_record(raw_item: dict[str, Any]) -> dict[str, Any] | None:
    src = str(raw_item.get("src", "")).strip()
    s3_key = str(raw_item.get("s3Key", "")).strip()
    if not src and not s3_key:
        return None

    category = str(raw_item.get("category", "fleet")).strip()
    if category not in CATEGORY_LABELS:
        category = "fleet"

    category_label = sanitize_title(
        str(raw_item.get("categoryLabel", "")),
        CATEGORY_LABELS[category],
    )
    title = sanitize_title(
        str(raw_item.get("title", "")),
        f"Hình ảnh {CATEGORY_LABELS[category]}",
    )
    span = str(raw_item.get("span", "1x1")).strip()
    if span not in ALLOWED_SPANS:
        span = "1x1"

    item_id = str(raw_item.get("id", "")).strip() or f"img-{uuid.uuid4().hex[:10]}"

    return {
        "id": item_id,
        "src": src,
        "s3Key": s3_key,
        "category": category,
        "categoryLabel": category_label,
        "title": title,
        "span": span,
    }


def delete_s3_object_if_unused(manifest: dict[str, Any], s3_key: str) -> bool:
    """Delete an object from S3/R2 only if it belongs to our prefix and is no longer referenced anywhere."""
    if not s3_key or not s3_key.startswith(f"{S3_KEY_PREFIX}/"):
        return False

    # Check canonical gallery items
    index_items = manifest.get("pages", {}).get("index", {}).get("items", [])
    if isinstance(index_items, list) and any(it.get("s3Key") == s3_key for it in index_items):
        return False

    # Check featured showcase slots
    featured_slots = manifest.get("featured", [])
    if isinstance(featured_slots, list) and any(sl.get("s3Key") == s3_key for sl in featured_slots):
        return False

    s3_client.delete_object(Bucket=S3_BUCKET_NAME, Key=s3_key)
    return True


def put_object_to_s3(raw_bytes: bytes, s3_key: str, content_type: str) -> str:
    put_kwargs: dict[str, Any] = {
        "Bucket": S3_BUCKET_NAME,
        "Key": s3_key,
        "Body": raw_bytes,
        "ContentType": content_type,
        "CacheControl": "public, max-age=31536000",
    }
    if S3_OBJECT_ACL:
        put_kwargs["ACL"] = S3_OBJECT_ACL
    s3_client.put_object(**put_kwargs)
    return build_media_url(s3_key)


def put_image_to_s3(raw_bytes: bytes, folder: str) -> tuple[str, str, int, int, str]:
    mime_type, ext, width, height = validate_image_bytes(raw_bytes)
    item_uuid = uuid.uuid4().hex[:12]
    s3_key = f"{S3_KEY_PREFIX}/{folder}/{item_uuid}.{ext}"
    url = put_object_to_s3(raw_bytes, s3_key, mime_type)
    return item_uuid, s3_key, width, height, url


# =============================================================================
# API ROUTES — GALLERY (SINGLE SOURCE OF TRUTH SYNCED BETWEEN index & thu-vien)
# =============================================================================
@app.get("/api/gallery/config")
def get_gallery_config():
    ready, err = ensure_s3_ready()
    return jsonify({
        "ok": True,
        "s3Configured": ready,
        "s3Message": err,
        "authRequired": bool(GALLERY_ADMIN_TOKEN),
        "maxUploadMb": MAX_UPLOAD_MB,
        "maxVideoUploadMb": MAX_VIDEO_UPLOAD_MB,
        "categories": CATEGORY_LABELS,
    })


@app.post("/api/gallery/auth")
def verify_admin_auth():
    if not GALLERY_ADMIN_TOKEN:
        return jsonify({"ok": True, "authRequired": False})
    data = request.get_json(silent=True) or {}
    token = str(data.get("token", "")).strip()
    if token and secrets.compare_digest(token, GALLERY_ADMIN_TOKEN):
        return jsonify({"ok": True, "authRequired": True})
    return jsonify({"ok": False, "error": "Mã quản trị không chính xác."}), 401


@app.get("/api/gallery")
def get_gallery_page():
    page = request.args.get("page", "index").strip()
    if page not in ALLOWED_PAGES:
        return jsonify({"ok": False, "error": "Tham số page không hợp lệ."}), 400

    ready, err = ensure_s3_ready()
    if not ready:
        return jsonify({"ok": False, "s3Configured": False, "error": err}), 503

    try:
        manifest = load_manifest_from_s3()
    except (ClientError, BotoCoreError, RuntimeError) as exc:
        return jsonify({"ok": False, "error": f"Không thể đọc dữ liệu từ bucket: {exc}"}), 502

    # Always serve the canonical index gallery so thu-vien.html is 100% synced with index.html
    canonical_state = manifest["pages"]["index"]

    return jsonify({
        "ok": True,
        "page": page,
        "updatedAt": manifest.get("updatedAt"),
        "settings": validate_layout_settings(canonical_state.get("settings")),
        "items": resolve_page_items(canonical_state.get("items")),
        "featured": resolve_featured_slots(manifest.get("featured")),
    })


@app.post("/api/gallery/upload")
def upload_gallery_images():
    auth_error = require_admin()
    if auth_error is not None:
        return auth_error

    ready, err = ensure_s3_ready()
    if not ready:
        return jsonify({"ok": False, "error": err}), 503

    category = request.form.get("category", "fleet").strip()
    if category not in CATEGORY_LABELS:
        category = "fleet"

    custom_title = request.form.get("title", "").strip()
    span = request.form.get("span", "1x1").strip()
    if span not in ALLOWED_SPANS:
        span = "1x1"

    files = request.files.getlist("files")
    if not files:
        single_file = request.files.get("file")
        if single_file:
            files = [single_file]

    if not files:
        return jsonify({"ok": False, "error": "Vui lòng chọn ít nhất một file ảnh để tải lên."}), 400

    uploaded_items: list[dict[str, Any]] = []
    errors: list[str] = []

    for idx, storage_file in enumerate(files):
        original_name = storage_file.filename or f"image-{idx + 1}"
        raw_bytes = storage_file.read()

        try:
            item_uuid, s3_key, width, height, url = put_image_to_s3(raw_bytes, category)
        except ValueError as exc:
            errors.append(f"{original_name}: {exc}")
            continue
        except (ClientError, BotoCoreError) as exc:
            errors.append(f"{original_name}: Lỗi upload lưu trữ ({exc})")
            continue

        stem = Path(original_name).stem.replace("_", " ").replace("-", " ").strip()
        if custom_title:
            item_title = f"{custom_title} #{idx + 1}" if len(files) > 1 else custom_title
        else:
            item_title = sanitize_title(stem, f"Hình ảnh {CATEGORY_LABELS[category]}")

        uploaded_items.append({
            "id": f"s3-{item_uuid}",
            "src": url,
            "s3Key": s3_key,
            "category": category,
            "categoryLabel": CATEGORY_LABELS[category],
            "title": item_title,
            "span": span,
            "width": width,
            "height": height,
            "uploadedAt": datetime.now(timezone.utc).isoformat(),
        })

    if not uploaded_items:
        return jsonify({
            "ok": False,
            "error": "Không có ảnh nào được tải lên thành công.",
            "details": errors,
        }), 400

    try:
        manifest = load_manifest_from_s3()
        canonical_items = manifest["pages"]["index"]["items"]
        manifest["pages"]["index"]["items"] = canonical_items + uploaded_items
        save_manifest_to_s3(manifest)
    except (ClientError, BotoCoreError, RuntimeError) as exc:
        errors.append(f"Ảnh đã lên bucket nhưng chưa cập nhật được file bố cục: {exc}")

    return jsonify({
        "ok": True,
        "uploaded": uploaded_items,
        "warnings": errors,
    }), 201


@app.post("/api/gallery/items/<item_id>/replace")
def replace_gallery_item_image(item_id: str):
    auth_error = require_admin()
    if auth_error is not None:
        return auth_error

    ready, err = ensure_s3_ready()
    if not ready:
        return jsonify({"ok": False, "error": err}), 503

    category = request.form.get("category", "fleet").strip()
    if category not in CATEGORY_LABELS:
        category = "fleet"

    old_s3_key = request.form.get("oldS3Key", "").strip()

    storage_file = request.files.get("file")
    if not storage_file:
        files = request.files.getlist("files")
        storage_file = files[0] if files else None
    if not storage_file:
        return jsonify({"ok": False, "error": "Vui lòng chọn ảnh mới để thay thế."}), 400

    raw_bytes = storage_file.read()
    try:
        _, new_s3_key, width, height, new_url = put_image_to_s3(raw_bytes, category)
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except (ClientError, BotoCoreError) as exc:
        return jsonify({"ok": False, "error": f"Lỗi khi upload ảnh thay thế: {exc}"}), 502

    replaced_old_key = old_s3_key
    try:
        manifest = load_manifest_from_s3()
        for item in manifest["pages"]["index"]["items"]:
            if item.get("id") == item_id:
                if not replaced_old_key and item.get("s3Key"):
                    replaced_old_key = str(item["s3Key"])
                item["src"] = new_url
                item["s3Key"] = new_s3_key
                item["width"] = width
                item["height"] = height
                item["updatedAt"] = datetime.now(timezone.utc).isoformat()

        if replaced_old_key and replaced_old_key != new_s3_key:
            try:
                delete_s3_object_if_unused(manifest, replaced_old_key)
            except (ClientError, BotoCoreError):
                pass

        save_manifest_to_s3(manifest)
    except (ClientError, BotoCoreError, RuntimeError) as exc:
        return jsonify({"ok": False, "error": f"Lỗi khi cập nhật manifest: {exc}"}), 502

    return jsonify({
        "ok": True,
        "id": item_id,
        "src": new_url,
        "s3Key": new_s3_key,
        "width": width,
        "height": height,
    })


@app.put("/api/gallery/layout")
def save_gallery_layout():
    auth_error = require_admin()
    if auth_error is not None:
        return auth_error

    ready, err = ensure_s3_ready()
    if not ready:
        return jsonify({"ok": False, "error": err}), 503

    payload = request.get_json(silent=True) or {}
    settings = validate_layout_settings(payload.get("settings"))
    raw_items = payload.get("items")
    if not isinstance(raw_items, list):
        return jsonify({"ok": False, "error": "Danh sách items không hợp lệ."}), 400

    sanitized_items: list[dict[str, Any]] = []
    for raw_item in raw_items:
        if isinstance(raw_item, dict):
            clean = sanitize_item_record(raw_item)
            if clean is not None:
                sanitized_items.append(clean)

    try:
        manifest = load_manifest_from_s3()
        manifest["pages"]["index"] = {
            "settings": settings,
            "items": sanitized_items,
        }
        save_manifest_to_s3(manifest)
    except (ClientError, BotoCoreError, RuntimeError) as exc:
        return jsonify({"ok": False, "error": f"Lỗi khi lưu bố cục: {exc}"}), 502

    return jsonify({
        "ok": True,
        "updatedAt": manifest.get("updatedAt"),
        "count": len(sanitized_items),
        "settings": settings,
    })


@app.delete("/api/gallery/items/<item_id>")
def delete_gallery_item(item_id: str):
    """Delete an image from the canonical gallery (synced to both index & thu-vien) and remove from S3/R2."""
    auth_error = require_admin()
    if auth_error is not None:
        return auth_error

    ready, err = ensure_s3_ready()
    if not ready:
        return jsonify({"ok": False, "error": err}), 503

    s3_key_param = request.args.get("s3Key", "").strip()

    try:
        manifest = load_manifest_from_s3()
    except (ClientError, BotoCoreError, RuntimeError) as exc:
        return jsonify({"ok": False, "error": f"Không thể đọc manifest: {exc}"}), 502

    key_to_delete = s3_key_param
    remaining = []
    for item in manifest["pages"]["index"]["items"]:
        if item.get("id") == item_id:
            if not key_to_delete and item.get("s3Key"):
                key_to_delete = str(item["s3Key"])
            continue
        remaining.append(item)

    manifest["pages"]["index"]["items"] = remaining

    deleted_from_s3 = False
    if key_to_delete:
        try:
            deleted_from_s3 = delete_s3_object_if_unused(manifest, key_to_delete)
        except (ClientError, BotoCoreError) as exc:
            return jsonify({"ok": False, "error": f"Lỗi khi xóa ảnh trên bucket: {exc}"}), 502

    try:
        save_manifest_to_s3(manifest)
    except (ClientError, BotoCoreError, RuntimeError) as exc:
        return jsonify({"ok": False, "error": f"Lỗi khi cập nhật manifest: {exc}"}), 502

    return jsonify({
        "ok": True,
        "deletedId": item_id,
        "deletedFromS3": deleted_from_s3,
    })


# =============================================================================
# API ROUTES — FEATURED SHOWCASE (1 VIDEO + 3 FEATURED IMAGES)
# =============================================================================
@app.get("/api/gallery/featured")
def get_featured_showcase():
    ready, err = ensure_s3_ready()
    if not ready:
        return jsonify({"ok": False, "s3Configured": False, "error": err}), 503
    try:
        manifest = load_manifest_from_s3()
    except (ClientError, BotoCoreError, RuntimeError) as exc:
        return jsonify({"ok": False, "error": f"Không thể đọc dữ liệu nổi bật: {exc}"}), 502
    return jsonify({
        "ok": True,
        "featured": resolve_featured_slots(manifest.get("featured")),
    })


@app.post("/api/gallery/featured/<int:slot_index>/upload")
def upload_featured_slot(slot_index: int):
    auth_error = require_admin()
    if auth_error is not None:
        return auth_error

    if slot_index < 0 or slot_index >= FEATURED_SLOT_COUNT:
        return jsonify({"ok": False, "error": "Vị trí phân cảnh tiêu biểu không hợp lệ (0–3)."}), 400

    ready, err = ensure_s3_ready()
    if not ready:
        return jsonify({"ok": False, "error": err}), 503

    storage_file = request.files.get("file")
    if not storage_file:
        files = request.files.getlist("files")
        storage_file = files[0] if files else None
    if not storage_file:
        return jsonify({"ok": False, "error": "Vui lòng chọn file để tải lên."}), 400

    original_name = storage_file.filename or f"featured-{slot_index}"
    raw_bytes = storage_file.read()
    is_video_slot = slot_index == 0

    try:
        if is_video_slot:
            mime_type, ext = validate_video_bytes(raw_bytes, original_name)
            item_uuid = uuid.uuid4().hex[:12]
            new_s3_key = f"{S3_KEY_PREFIX}/featured/video-{item_uuid}.{ext}"
            new_url = put_object_to_s3(raw_bytes, new_s3_key, mime_type)
        else:
            _, new_s3_key, _, _, new_url = put_image_to_s3(raw_bytes, "featured")
    except ValueError as exc:
        return jsonify({"ok": False, "error": str(exc)}), 400
    except (ClientError, BotoCoreError) as exc:
        return jsonify({"ok": False, "error": f"Lỗi khi tải lên bucket: {exc}"}), 502

    custom_title = request.form.get("title", "").strip()
    custom_caption = request.form.get("caption", "").strip()
    custom_tag = request.form.get("tag", "").strip()

    try:
        manifest = load_manifest_from_s3()
        slot = manifest["featured"][slot_index]
        old_s3_key = (slot.get("s3Key") or "").strip()

        stem = Path(original_name).stem.replace("_", " ").replace("-", " ").strip()
        if is_video_slot:
            slot["type"] = "video"
            slot["videoSrc"] = new_url
            slot["src"] = ""
            slot["tag"] = sanitize_title(custom_tag, slot.get("tag") or "Video tiêu biểu")
            slot["title"] = sanitize_title(custom_title, stem or "Video thực tế đội tàu Bình Khương")
            slot["caption"] = sanitize_title(
                custom_caption,
                slot.get("caption") or "Ghi hình thực tế hoạt động vận tải đường thủy nội địa và tuyến Campuchia.",
            )
        else:
            slot["type"] = "image"
            slot["src"] = new_url
            slot["videoSrc"] = ""
            slot["tag"] = sanitize_title(custom_tag, slot.get("tag") or f"Phân cảnh tiêu biểu #{slot_index}")
            slot["title"] = sanitize_title(custom_title, stem or f"Hình ảnh hoạt động tiêu biểu #{slot_index}")
            slot["caption"] = sanitize_title(
                custom_caption,
                slot.get("caption") or "Ghi nhận thực tế năng lực khai thác đội tàu, đội xe và cảng biển Bình Khương.",
            )

        slot["s3Key"] = new_s3_key
        slot["uploadedAt"] = datetime.now(timezone.utc).isoformat()
        manifest["featured"][slot_index] = slot

        if old_s3_key and old_s3_key != new_s3_key:
            try:
                delete_s3_object_if_unused(manifest, old_s3_key)
            except (ClientError, BotoCoreError):
                pass

        save_manifest_to_s3(manifest)
    except (ClientError, BotoCoreError, RuntimeError) as exc:
        return jsonify({"ok": False, "error": f"Lỗi khi lưu phân cảnh tiêu biểu: {exc}"}), 502

    resolved = resolve_featured_slots(manifest["featured"])[slot_index]
    return jsonify({"ok": True, "slot": resolved}), 201


@app.put("/api/gallery/featured/<int:slot_index>")
def update_featured_slot_meta(slot_index: int):
    auth_error = require_admin()
    if auth_error is not None:
        return auth_error

    if slot_index < 0 or slot_index >= FEATURED_SLOT_COUNT:
        return jsonify({"ok": False, "error": "Vị trí phân cảnh tiêu biểu không hợp lệ (0–3)."}), 400

    ready, err = ensure_s3_ready()
    if not ready:
        return jsonify({"ok": False, "error": err}), 503

    payload = request.get_json(silent=True) or {}

    try:
        manifest = load_manifest_from_s3()
        slot = manifest["featured"][slot_index]
        if "tag" in payload:
            slot["tag"] = sanitize_title(str(payload.get("tag", "")), slot["tag"])
        if "title" in payload:
            slot["title"] = sanitize_title(str(payload.get("title", "")), slot["title"])
        if "caption" in payload:
            slot["caption"] = sanitize_title(str(payload.get("caption", "")), slot["caption"])
        manifest["featured"][slot_index] = slot
        save_manifest_to_s3(manifest)
    except (ClientError, BotoCoreError, RuntimeError) as exc:
        return jsonify({"ok": False, "error": f"Lỗi khi cập nhật thông tin phân cảnh: {exc}"}), 502

    resolved = resolve_featured_slots(manifest["featured"])[slot_index]
    return jsonify({"ok": True, "slot": resolved})


@app.delete("/api/gallery/featured/<int:slot_index>")
def delete_featured_slot(slot_index: int):
    auth_error = require_admin()
    if auth_error is not None:
        return auth_error

    if slot_index < 0 or slot_index >= FEATURED_SLOT_COUNT:
        return jsonify({"ok": False, "error": "Vị trí phân cảnh tiêu biểu không hợp lệ (0–3)."}), 400

    ready, err = ensure_s3_ready()
    if not ready:
        return jsonify({"ok": False, "error": err}), 503

    try:
        manifest = load_manifest_from_s3()
        old_s3_key = (manifest["featured"][slot_index].get("s3Key") or "").strip()
        manifest["featured"][slot_index] = default_featured_slot(slot_index)

        deleted_from_s3 = False
        if old_s3_key:
            try:
                deleted_from_s3 = delete_s3_object_if_unused(manifest, old_s3_key)
            except (ClientError, BotoCoreError) as exc:
                return jsonify({"ok": False, "error": f"Lỗi khi xóa file trên bucket: {exc}"}), 502

        save_manifest_to_s3(manifest)
    except (ClientError, BotoCoreError, RuntimeError) as exc:
        return jsonify({"ok": False, "error": f"Lỗi khi cập nhật manifest: {exc}"}), 502

    return jsonify({
        "ok": True,
        "slot": manifest["featured"][slot_index],
        "deletedFromS3": deleted_from_s3,
    })


# =============================================================================
# STATIC SITE SERVING
# =============================================================================
@app.get("/")
def serve_home():
    return send_from_directory(BASE_DIR, "index.html")


@app.get("/<path:filepath>")
def serve_static_files(filepath: str):
    normalized = Path(filepath).parts
    if any(part.startswith(".") for part in normalized) or filepath in {"app.py", "requirements.txt", "Dockerfile"}:
        return jsonify({"ok": False, "error": "Forbidden"}), 403
    return send_from_directory(BASE_DIR, filepath)


if __name__ == "__main__":
    port = int(os.getenv("PORT", "5000"))
    debug_mode = os.getenv("FLASK_DEBUG", "false").lower() == "true"
    ready, msg = ensure_s3_ready()
    print(f"[BinhKhuong Gallery Server] http://127.0.0.1:{port}")
    print(f"[Storage Status] {'Connected to bucket: ' + S3_BUCKET_NAME if ready else msg}")
    app.run(host="0.0.0.0", port=port, debug=debug_mode)
