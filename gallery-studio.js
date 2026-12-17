/**
 * Binh Khuong Co., Ltd. — Unified Gallery & Featured Showcase Studio (Cloudflare R2 / AWS S3)
 *
 * Dual-domain deployment architecture:
 * - Admin subdomain (e.g. admin.tenmien.vn, localhost, 127.0.0.1):
 *     Connects to Python Flask backend (/api/gallery/*) for uploading, editing, reordering & deleting media on R2/S3.
 * - Main public domain (e.g. tenmien.vn, www.tenmien.vn on Cloudflare Pages):
 *     Automatically switches to read-only visitor mode and fetches gallery-layout.json directly from Cloudflare R2 public URL.
 */
(function () {
	"use strict";

	// =========================================================================
	// CẤU HÌNH TRIỂN KHAI (Cập nhật 2 dòng dưới sau khi gắn tên miền & R2)
	// =========================================================================
	const DEFAULT_CONFIG = {
		// URL công khai của file gallery-layout.json trên Cloudflare R2 (dành cho End-user đọc trực tiếp)
		// Ví dụ: "https://media.binhkhuong.com/binhkhuong/gallery/gallery-layout.json"
		manifestUrl: "https://media.binhkhuong.com/binhkhuong/gallery/gallery-layout.json",

		// URL gốc công khai của R2 bucket (tùy chọn — mặc định tự suy ra từ manifestUrl)
		// Ví dụ: "https://media.binhkhuong.vn"
		mediaBaseUrl: "",

		// Danh sách domain được phép bật chế độ Admin chỉnh sửa.
		// Mọi domain khác (như binhkhuong.vn, www.binhkhuong.vn) sẽ tự động chuyển sang chế độ End-user (chỉ xem).
		adminHosts: ["localhost", "127.0.0.1", "admin.binhkhuong.com"],
	};

	const mountNode = document.getElementById("galleryStudioMount");
	const galleryGrid = document.getElementById("galleryGrid");
	if (!mountNode || !galleryGrid) return;

	const USER_CONFIG =
		typeof window.BK_GALLERY_CONFIG === "object" && window.BK_GALLERY_CONFIG
			? window.BK_GALLERY_CONFIG
			: {};

	const PAGE_NAME = mountNode.dataset.page || "index";

	const ADMIN_HOSTS = (
		mountNode.dataset.adminHosts
			? mountNode.dataset.adminHosts.split(",").map((h) => h.trim().toLowerCase())
			: Array.isArray(USER_CONFIG.adminHosts)
				? USER_CONFIG.adminHosts.map((h) => String(h).trim().toLowerCase())
				: DEFAULT_CONFIG.adminHosts
	).filter(Boolean);

	const CURRENT_HOST = (window.location.hostname || "").toLowerCase();
	const IS_LOCAL_FILE = window.location.protocol === "file:";
	const IS_ADMIN_HOST =
		IS_LOCAL_FILE ||
		ADMIN_HOSTS.includes(CURRENT_HOST) ||
		CURRENT_HOST.startsWith("admin.");

	const IS_READONLY =
		mountNode.dataset.readonly === "true" ||
		window.BK_GALLERY_READONLY === true ||
		PAGE_NAME !== "index" ||
		!IS_ADMIN_HOST;

	const MANIFEST_URL = (
		mountNode.dataset.manifestUrl ||
		window.BK_GALLERY_MANIFEST_URL ||
		USER_CONFIG.manifestUrl ||
		DEFAULT_CONFIG.manifestUrl ||
		""
	).trim();

	const MEDIA_BASE_URL = (
		mountNode.dataset.mediaBaseUrl ||
		USER_CONFIG.mediaBaseUrl ||
		DEFAULT_CONFIG.mediaBaseUrl ||
		(function () {
			if (!MANIFEST_URL) return "";
			try {
				return new URL(MANIFEST_URL).origin;
			} catch (e) {
				return "";
			}
		})()
	)
		.trim()
		.replace(/\/+$/, "");

	const API_BASE =
		typeof window.BK_GALLERY_API_BASE === "string"
			? window.BK_GALLERY_API_BASE.replace(/\/+$/, "")
			: IS_LOCAL_FILE
				? "http://127.0.0.1:5000"
				: "";

	const STORAGE_TOKEN_KEY = "bk_gallery_admin_token";
	const LOCAL_FALLBACK_KEY = "bk_gallery_canonical_v3";

	const CATEGORY_MAP = {
		cambodia: "Tuyến Campuchia",
		trucks: "Đội xe vận tải",
		fleet: "Đội sà lan",
		port: "Cảng biển & Xếp dỡ",
		ops247: "Vận hành 24/7",
	};

	const CATEGORY_SHORT_LABELS = {
		cambodia: "Tàu tại Campuchia",
		trucks: PAGE_NAME === "index" ? "Đội xe" : "Đội xe vận tải",
		fleet: "Đội sà lan",
		port: "Cảng biển & Xếp dỡ",
		ops247: "Vận hành 24/7",
	};

	function createDefaultFeaturedSlots() {
		return [
			{
				slot: 0,
				type: "video",
				src: "",
				videoSrc: "",
				s3Key: "",
				tag: "Video tiêu biểu",
				title: "Video thực tế đội tàu & cảng biển",
				caption:
					"Ghi hình thực tế hoạt động vận tải đường thủy nội địa và tuyến Campuchia.",
			},
			{
				slot: 1,
				type: "image",
				src: "",
				videoSrc: "",
				s3Key: "",
				tag: "Phân cảnh tiêu biểu #1",
				title: "Hình ảnh hoạt động tiêu biểu #1",
				caption:
					"Ghi nhận thực tế năng lực khai thác đội tàu, đội xe và cảng biển Bình Khương.",
			},
			{
				slot: 2,
				type: "image",
				src: "",
				videoSrc: "",
				s3Key: "",
				tag: "Phân cảnh tiêu biểu #2",
				title: "Hình ảnh hoạt động tiêu biểu #2",
				caption:
					"Ghi nhận thực tế năng lực khai thác đội tàu, đội xe và cảng biển Bình Khương.",
			},
			{
				slot: 3,
				type: "image",
				src: "",
				videoSrc: "",
				s3Key: "",
				tag: "Phân cảnh tiêu biểu #3",
				title: "Hình ảnh hoạt động tiêu biểu #3",
				caption:
					"Ghi nhận thực tế năng lực khai thác đội tàu, đội xe và cảng biển Bình Khương.",
			},
		];
	}

	const state = {
		currentFilter: "all",
		layoutOpen: false,
		reorderEnabled: false,
		serverOnline: false,
		s3Configured: false,
		authRequired: false,
		adminToken: sessionStorage.getItem(STORAGE_TOKEN_KEY) || "",
		maxUploadMb: 10,
		maxVideoUploadMb: 50,
		isUploading: false,
		featuredUploadingSlot: null,
		activeFeaturedIndex: 0,
		featuredSlots: createDefaultFeaturedSlots(),
		settings: {
			columns: 4,
			aspectRatio: "4/3",
			gap: "18",
		},
		draggedElement: null,
		editingItemEl: null,
		editingFeaturedSlotIndex: null,
		pendingAuthAction: null,
		toastTimer: null,
	};

	// =========================================================================
	// 1. SCOPED STYLES
	// =========================================================================
	function injectStudioStyles() {
		if (document.getElementById("bkGalleryStudioStyles")) return;
		const styleEl = document.createElement("style");
		styleEl.id = "bkGalleryStudioStyles";
		styleEl.textContent = `
			/* Dynamic Grid Layout Variables */
			#galleryGrid.has-custom-layout {
				grid-template-columns: repeat(var(--gallery-cols, 4), 1fr);
				gap: var(--gallery-gap, 18px);
				grid-auto-flow: dense;
			}

			#galleryGrid.has-custom-layout .gallery-item,
			#galleryGrid.has-custom-layout .gallery-upload-slot {
				aspect-ratio: var(--gallery-aspect, 4 / 3);
			}

			#galleryGrid .gallery-item[data-span="2x1"] {
				grid-column: span 2;
				aspect-ratio: auto;
				min-height: 220px;
			}

			#galleryGrid .gallery-item[data-span="1x2"] {
				grid-row: span 2;
				aspect-ratio: auto;
				min-height: 220px;
			}

			#galleryGrid .gallery-item[data-span="2x2"] {
				grid-column: span 2;
				grid-row: span 2;
				aspect-ratio: auto;
				min-height: 280px;
			}

			@media (max-width: 1024px) {
				#galleryGrid.has-custom-layout {
					grid-template-columns: repeat(min(var(--gallery-cols, 4), 3), 1fr);
				}
			}

			@media (max-width: 640px) {
				#galleryGrid.has-custom-layout {
					grid-template-columns: repeat(2, 1fr);
					gap: 12px;
				}
				#galleryGrid .gallery-item[data-span="2x1"],
				#galleryGrid .gallery-item[data-span="2x2"] {
					grid-column: span 2;
				}
				#galleryGrid .gallery-item[data-span="1x2"] {
					grid-row: span 1;
				}
			}

			/* Featured Showcase Stage & Thumbs */
			.showcase-stage video.featured-video-preview {
				width: 100%;
				height: 100%;
				object-fit: cover;
				display: block;
				background-color: #071910;
			}

			.showcase-stage.is-empty-slot {
				background: linear-gradient(155deg, #f6faf7 0%, #e6f4ec 100%);
				border: 2px dashed var(--bk-border);
				box-shadow: none;
				display: flex;
				align-items: center;
				justify-content: center;
				transition: border-color var(--bk-transition), background-color var(--bk-transition);
			}

			.showcase-stage.is-empty-slot.is-readonly-empty {
				cursor: default;
				border-style: solid;
			}

			.showcase-stage.is-empty-slot:not(.is-readonly-empty):hover,
			.showcase-stage.is-dragover {
				border-color: var(--bk-green-primary);
				background: #dcfce7;
			}

			.bk-featured-empty {
				display: flex;
				flex-direction: column;
				align-items: center;
				justify-content: center;
				text-align: center;
				padding: 36px 28px;
				gap: 12px;
				color: var(--bk-green-dark);
			}

			.bk-featured-empty__icon {
				width: 64px;
				height: 64px;
				border-radius: 50%;
				background-color: #ffffff;
				color: var(--bk-green-primary);
				display: inline-flex;
				align-items: center;
				justify-content: center;
				box-shadow: var(--bk-shadow-sm);
			}

			.bk-featured-empty__title {
				font-size: 1.12rem;
				font-weight: 800;
				color: var(--bk-green-dark);
			}

			.bk-featured-empty__hint {
				font-size: 0.88rem;
				color: var(--bk-text-muted);
				max-width: 380px;
			}

			.bk-featured-edit-btn {
				display: inline-flex;
				align-items: center;
				gap: 5px;
				padding: 6px 13px;
				border-radius: 999px;
				background-color: rgba(11, 59, 36, 0.86);
				color: #ffffff;
				border: 1px solid rgba(255, 255, 255, 0.34);
				font-size: 0.78rem;
				font-weight: 700;
				backdrop-filter: blur(6px);
				transition: all 0.2s ease;
			}

			.bk-featured-edit-btn:hover {
				background-color: var(--bk-green-primary);
				transform: scale(1.04);
			}

			.playlist-thumb.is-empty-thumb {
				border: 2px dashed var(--bk-border);
				background-color: #ffffff;
				display: flex;
				flex-direction: column;
				align-items: center;
				justify-content: center;
				gap: 3px;
				color: var(--bk-green-primary);
				font-size: 0.72rem;
				font-weight: 800;
			}

			.playlist-thumb.is-empty-thumb:hover,
			.playlist-thumb.is-empty-thumb.is-active,
			.playlist-thumb.is-dragover {
				border-color: var(--bk-green-primary);
				background-color: var(--bk-green-soft);
			}

			.playlist-thumb video {
				width: 100%;
				height: 100%;
				object-fit: cover;
				display: block;
				pointer-events: none;
			}

			/* Archive Read-Only Empty Video Card (thu-vien.html) */
			.bk-video-empty-card {
				display: flex;
				flex-direction: column;
				align-items: center;
				justify-content: center;
				text-align: center;
				min-height: 290px;
				padding: 36px 24px;
				gap: 10px;
				background: linear-gradient(180deg, #0b3b24 0%, #072617 100%);
				color: #ffffff;
			}

			.bk-video-empty-card p {
				color: var(--bk-text-light);
				font-size: 0.9rem;
				max-width: 420px;
			}

			/* Empty Upload Card Slot (Admin mode only) */
			.gallery-upload-slot {
				position: relative;
				aspect-ratio: 4 / 3;
				border-radius: var(--bk-radius-md);
				border: 2px dashed var(--bk-border);
				background: linear-gradient(180deg, #ffffff 0%, var(--bk-bg-subtle) 100%);
				display: flex;
				flex-direction: column;
				align-items: center;
				justify-content: center;
				text-align: center;
				padding: 18px 14px;
				gap: 8px;
				cursor: pointer;
				color: var(--bk-green-dark);
				transition: all var(--bk-transition);
			}

			.gallery-upload-slot:hover,
			.gallery-upload-slot.is-dragover {
				border-color: var(--bk-green-primary);
				background: var(--bk-green-soft);
				transform: translateY(-2px);
				box-shadow: var(--bk-shadow-sm);
			}

			.gallery-upload-slot.is-uploading {
				pointer-events: none;
				opacity: 0.78;
			}

			.gallery-upload-slot__icon {
				width: 46px;
				height: 46px;
				border-radius: 50%;
				background-color: var(--bk-green-soft);
				color: var(--bk-green-primary);
				display: inline-flex;
				align-items: center;
				justify-content: center;
				transition: transform var(--bk-transition), background-color var(--bk-transition), color var(--bk-transition);
			}

			.gallery-upload-slot:hover .gallery-upload-slot__icon {
				background-color: var(--bk-green-primary);
				color: #ffffff;
				transform: scale(1.06);
			}

			.gallery-upload-slot__title {
				font-size: 0.9rem;
				font-weight: 800;
				color: var(--bk-green-dark);
				line-height: 1.3;
			}

			.gallery-upload-slot__hint {
				font-size: 0.76rem;
				color: var(--bk-text-muted);
				line-height: 1.35;
			}

			@keyframes bkUploadSpin {
				to { transform: rotate(360deg); }
			}

			.bk-spinner {
				width: 24px;
				height: 24px;
				border-radius: 50%;
				border: 3px solid rgba(0, 122, 61, 0.2);
				border-top-color: var(--bk-green-primary);
				animation: bkUploadSpin 0.8s linear infinite;
			}

			/* Empty state container */
			.bk-all-empty {
				grid-column: 1 / -1;
				padding: 44px 24px;
				text-align: center;
				border-radius: var(--bk-radius-lg);
				border: 2px dashed var(--bk-border);
				background: linear-gradient(180deg, #ffffff 0%, var(--bk-bg-subtle) 100%);
			}

			.bk-all-empty__title {
				font-size: 1.02rem;
				font-weight: 800;
				color: var(--bk-green-dark);
				margin-bottom: 6px;
			}

			.bk-all-empty__desc {
				font-size: 0.88rem;
				color: var(--bk-text-muted);
				max-width: 560px;
				margin: 0 auto 18px;
			}

			.bk-all-empty__chips {
				display: flex;
				flex-wrap: wrap;
				justify-content: center;
				gap: 8px;
			}

			.bk-all-empty__chip {
				padding: 8px 15px;
				border-radius: 999px;
				border: 1.5px solid var(--bk-green-primary);
				background-color: #ffffff;
				color: var(--bk-green-primary);
				font-size: 0.82rem;
				font-weight: 700;
				transition: all var(--bk-transition);
			}

			.bk-all-empty__chip:hover {
				background-color: var(--bk-green-primary);
				color: #ffffff;
				transform: translateY(-1px);
			}

			/* Per-card Edit Trigger Button (Admin mode only) */
			.bk-card-edit-btn {
				position: absolute;
				top: 10px;
				right: 10px;
				z-index: 6;
				display: inline-flex;
				align-items: center;
				gap: 5px;
				padding: 6px 11px;
				border-radius: 999px;
				background-color: rgba(11, 59, 36, 0.84);
				color: #ffffff;
				border: 1px solid rgba(255, 255, 255, 0.28);
				font-size: 0.76rem;
				font-weight: 700;
				backdrop-filter: blur(6px);
				box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);
				opacity: 0.9;
				transition: all 0.2s ease;
			}

			.bk-card-edit-btn:hover {
				opacity: 1;
				background-color: var(--bk-green-primary);
				transform: scale(1.04);
			}

			.bk-card-drag-badge {
				display: none;
				position: absolute;
				top: 10px;
				left: 10px;
				z-index: 6;
				padding: 5px 9px;
				border-radius: 999px;
				background-color: rgba(255, 255, 255, 0.94);
				color: var(--bk-green-dark);
				font-size: 0.72rem;
				font-weight: 800;
				box-shadow: 0 2px 8px rgba(0, 0, 0, 0.16);
				pointer-events: none;
			}

			#galleryGrid.is-reorder-mode .bk-card-drag-badge {
				display: inline-flex;
			}

			#galleryGrid.is-reorder-mode .gallery-item {
				cursor: grab;
			}

			#galleryGrid.is-reorder-mode .gallery-item:active {
				cursor: grabbing;
			}

			#galleryGrid.is-reorder-mode .gallery-item.is-dragging {
				opacity: 0.42;
				transform: scale(0.96);
				outline: 2px solid var(--bk-green-primary);
			}

			#galleryGrid.is-reorder-mode .gallery-item.is-drop-target {
				outline: 3px dashed var(--bk-red-accent);
				outline-offset: 2px;
			}

			/* Compact Layout Control Button in Toolbar (Admin mode only) */
			.bk-toolbar-right {
				display: inline-flex;
				align-items: center;
				gap: 12px;
				flex-wrap: wrap;
			}

			.bk-layout-toggle-btn {
				display: inline-flex;
				align-items: center;
				gap: 6px;
				padding: 7px 13px;
				border-radius: 999px;
				border: 1px solid var(--bk-border);
				background-color: #ffffff;
				color: var(--bk-text-main);
				font-size: 0.8rem;
				font-weight: 700;
				transition: all var(--bk-transition);
			}

			.bk-layout-toggle-btn:hover,
			.bk-layout-toggle-btn.is-active {
				border-color: var(--bk-green-primary);
				background-color: var(--bk-green-primary);
				color: #ffffff;
			}

			/* Compact Collapsible Layout Panel */
			.bk-layout-panel {
				display: none;
				margin-bottom: 20px;
				padding: 18px 20px;
				border-radius: var(--bk-radius-md);
				background-color: var(--bk-bg-subtle);
				border: 1px solid var(--bk-border);
			}

			.bk-layout-panel.is-open {
				display: block;
			}

			.bk-layout-panel__grid {
				display: grid;
				grid-template-columns: repeat(3, 1fr);
				gap: 16px;
				align-items: end;
			}

			.bk-layout-field {
				display: flex;
				flex-direction: column;
				gap: 6px;
			}

			.bk-layout-field label {
				font-size: 0.78rem;
				font-weight: 700;
				color: var(--bk-green-dark);
			}

			.bk-seg-group {
				display: flex;
				flex-wrap: wrap;
				gap: 6px;
			}

			.bk-seg-btn {
				flex: 1;
				min-width: 52px;
				padding: 7px 8px;
				border-radius: var(--bk-radius-sm);
				border: 1px solid var(--bk-border);
				background-color: #ffffff;
				color: var(--bk-text-muted);
				font-size: 0.78rem;
				font-weight: 700;
				transition: all var(--bk-transition);
			}

			.bk-seg-btn:hover {
				border-color: var(--bk-green-primary);
				color: var(--bk-green-primary);
			}

			.bk-seg-btn.is-active {
				background-color: var(--bk-green-primary);
				color: #ffffff;
				border-color: var(--bk-green-primary);
			}

			.bk-layout-panel__footer {
				display: flex;
				flex-wrap: wrap;
				align-items: center;
				justify-content: space-between;
				gap: 12px;
				margin-top: 14px;
				padding-top: 14px;
				border-top: 1px solid var(--bk-border-light);
			}

			.bk-checkbox-row {
				display: inline-flex;
				align-items: center;
				gap: 8px;
				font-size: 0.82rem;
				font-weight: 700;
				color: var(--bk-green-dark);
				cursor: pointer;
			}

			.bk-layout-actions {
				display: flex;
				flex-wrap: wrap;
				gap: 8px;
			}

			.bk-btn-sm {
				padding: 8px 15px;
				font-size: 0.84rem;
			}

			.bk-btn-ghost {
				border: 1px solid var(--bk-border);
				color: var(--bk-text-main);
				background-color: #ffffff;
			}

			.bk-btn-ghost:hover {
				border-color: var(--bk-green-primary);
				color: var(--bk-green-primary);
			}

			.bk-btn-danger {
				background-color: #fee2e2;
				color: #b91c1c;
				border: 1px solid #fecaca;
			}

			.bk-btn-danger:hover {
				background-color: var(--bk-red-accent);
				color: #ffffff;
				border-color: var(--bk-red-accent);
			}

			/* Floating Toast */
			.bk-toast-float {
				position: fixed;
				left: 24px;
				bottom: 24px;
				z-index: 2600;
				max-width: 420px;
				padding: 12px 16px;
				border-radius: var(--bk-radius-sm);
				font-size: 0.86rem;
				font-weight: 700;
				box-shadow: var(--bk-shadow-md);
				opacity: 0;
				transform: translateY(12px);
				pointer-events: none;
				transition: opacity 0.24s ease, transform 0.24s ease;
			}

			.bk-toast-float.is-visible {
				opacity: 1;
				transform: translateY(0);
				pointer-events: auto;
			}

			.bk-toast-float.is-success {
				background-color: var(--bk-green-dark);
				color: #ffffff;
			}

			.bk-toast-float.is-error {
				background-color: #991b1b;
				color: #ffffff;
			}

			.bk-toast-float.is-info {
				background-color: #0f4d2e;
				color: #ffffff;
			}

			/* Modals */
			.bk-studio-modal {
				position: fixed;
				inset: 0;
				z-index: 2500;
				display: none;
				align-items: center;
				justify-content: center;
				padding: 20px;
				background-color: rgba(7, 24, 15, 0.74);
				backdrop-filter: blur(6px);
			}

			.bk-studio-modal.is-open {
				display: flex;
			}

			.bk-studio-modal__card {
				width: 100%;
				max-width: 480px;
				background-color: #ffffff;
				border-radius: var(--bk-radius-lg);
				padding: 26px;
				box-shadow: var(--bk-shadow-lg);
				border: 1px solid var(--bk-border);
				max-height: 92vh;
				overflow-y: auto;
			}

			.bk-studio-modal__card h3 {
				font-size: 1.15rem;
				font-weight: 800;
				color: var(--bk-green-dark);
				margin-bottom: 6px;
			}

			.bk-studio-modal__card p {
				font-size: 0.85rem;
				color: var(--bk-text-muted);
				margin-bottom: 16px;
			}

			.bk-edit-preview-row {
				display: flex;
				align-items: center;
				gap: 14px;
				padding: 12px;
				border-radius: var(--bk-radius-md);
				background-color: var(--bk-bg-subtle);
				border: 1px solid var(--bk-border-light);
				margin-bottom: 16px;
			}

			.bk-edit-preview-thumb {
				width: 96px;
				height: 72px;
				border-radius: var(--bk-radius-sm);
				object-fit: cover;
				flex-shrink: 0;
				border: 1px solid var(--bk-border);
				background-color: #0b3b24;
			}

			.bk-edit-preview-actions {
				display: flex;
				flex-direction: column;
				gap: 6px;
				flex: 1;
			}

			.bk-studio-field {
				display: flex;
				flex-direction: column;
				gap: 5px;
				margin-bottom: 12px;
			}

			.bk-studio-field label {
				font-size: 0.78rem;
				font-weight: 700;
				color: var(--bk-text-main);
			}

			.bk-studio-input,
			.bk-studio-select {
				width: 100%;
				padding: 9px 12px;
				border-radius: var(--bk-radius-sm);
				border: 1.5px solid var(--bk-border);
				font-family: inherit;
				font-size: 0.875rem;
				color: var(--bk-text-main);
				background-color: #ffffff;
			}

			.bk-studio-input:focus,
			.bk-studio-select:focus {
				outline: none;
				border-color: var(--bk-green-primary);
				box-shadow: 0 0 0 3px rgba(0, 122, 61, 0.14);
			}

			.bk-studio-row {
				display: grid;
				grid-template-columns: repeat(2, 1fr);
				gap: 12px;
				margin-bottom: 12px;
			}

			.bk-move-row {
				display: flex;
				gap: 8px;
				margin-bottom: 14px;
			}

			.bk-move-row button {
				flex: 1;
			}

			.bk-studio-modal__footer {
				display: flex;
				flex-wrap: wrap;
				align-items: center;
				justify-content: space-between;
				gap: 10px;
				margin-top: 18px;
				padding-top: 14px;
				border-top: 1px solid var(--bk-border-light);
			}

			.bk-studio-modal__footer-right {
				display: flex;
				gap: 8px;
			}

			.bk-auth-err {
				display: none;
				margin-top: 8px;
				padding: 8px 12px;
				border-radius: var(--bk-radius-sm);
				background-color: #fee2e2;
				color: #991b1b;
				font-size: 0.82rem;
				font-weight: 600;
			}

			.bk-auth-err.is-visible {
				display: block;
			}

			@media (max-width: 820px) {
				.bk-layout-panel__grid {
					grid-template-columns: 1fr;
				}
			}

			@media (max-width: 640px) {
				.bk-studio-row {
					grid-template-columns: 1fr;
				}
				.bk-toast-float {
					left: 16px;
					right: 16px;
					bottom: 16px;
					max-width: none;
				}
			}
		`;
		document.head.appendChild(styleEl);
	}

	// =========================================================================
	// 2. RENDER EDITABLE CHROME (ONLY IN ADMIN MODE)
	// =========================================================================
	function buildCategoryOptions(selected = "fleet") {
		return Object.entries(CATEGORY_MAP)
			.map(
				([key, label]) =>
					`<option value="${key}" ${key === selected ? "selected" : ""}>${label}</option>`,
			)
			.join("");
	}

	function renderEditableChrome() {
		if (IS_READONLY) return;

		mountNode.innerHTML = `
			<div class="bk-layout-panel" id="bkLayoutPanel" aria-label="Tùy chỉnh bố cục lưới ảnh">
				<div class="bk-layout-panel__grid">
					<div class="bk-layout-field">
						<label>Số cột trên máy tính</label>
						<div class="bk-seg-group" data-setting-group="columns">
							<button type="button" class="bk-seg-btn" data-val="2">2 cột</button>
							<button type="button" class="bk-seg-btn" data-val="3">3 cột</button>
							<button type="button" class="bk-seg-btn is-active" data-val="4">4 cột</button>
							<button type="button" class="bk-seg-btn" data-val="5">5 cột</button>
						</div>
					</div>
					<div class="bk-layout-field">
						<label>Tỷ lệ khung ảnh</label>
						<div class="bk-seg-group" data-setting-group="aspectRatio">
							<button type="button" class="bk-seg-btn is-active" data-val="4/3">4:3</button>
							<button type="button" class="bk-seg-btn" data-val="16/9">16:9</button>
							<button type="button" class="bk-seg-btn" data-val="1/1">1:1</button>
							<button type="button" class="bk-seg-btn" data-val="3/4">3:4</button>
						</div>
					</div>
					<div class="bk-layout-field">
						<label>Khoảng cách ô ảnh</label>
						<div class="bk-seg-group" data-setting-group="gap">
							<button type="button" class="bk-seg-btn" data-val="10">Gọn</button>
							<button type="button" class="bk-seg-btn is-active" data-val="18">Vừa</button>
							<button type="button" class="bk-seg-btn" data-val="28">Rộng</button>
						</div>
					</div>
				</div>
				<div class="bk-layout-panel__footer">
					<label class="bk-checkbox-row">
						<input type="checkbox" id="bkReorderToggle" />
						Bật kéo thả để sắp xếp thứ tự ảnh
					</label>
					<div class="bk-layout-actions">
						<button type="button" class="btn bk-btn-sm bk-btn-ghost" id="bkResetLayoutBtn">Mặc định</button>
						<button type="button" class="btn btn--primary bk-btn-sm" id="bkSaveLayoutBtn">Lưu bố cục</button>
					</div>
				</div>
			</div>
		`;

		const toolbar = document.querySelector(".gallery-toolbar");
		const countEl = document.getElementById("galleryVisibleCount");
		if (toolbar && countEl && !document.getElementById("bkLayoutToggleBtn")) {
			const rightWrap = document.createElement("div");
			rightWrap.className = "bk-toolbar-right";
			countEl.parentNode.insertBefore(rightWrap, countEl);
			rightWrap.appendChild(countEl);

			const layoutBtn = document.createElement("button");
			layoutBtn.type = "button";
			layoutBtn.id = "bkLayoutToggleBtn";
			layoutBtn.className = "bk-layout-toggle-btn";
			layoutBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg> Bố cục`;
			rightWrap.appendChild(layoutBtn);
		}

		const auxWrap = document.createElement("div");
		auxWrap.innerHTML = `
			<input type="file" id="bkSlotFileInput" accept="image/jpeg,image/png,image/webp" multiple hidden />
			<input type="file" id="bkReplaceFileInput" accept="image/jpeg,image/png,image/webp" hidden />
			<input type="file" id="bkFeaturedVideoInput" accept="video/mp4,video/webm,video/quicktime" hidden />
			<input type="file" id="bkFeaturedImageInput" accept="image/jpeg,image/png,image/webp" hidden />

			<!-- Modal 1: Edit Gallery Item -->
			<div class="bk-studio-modal" id="bkEditItemModal" role="dialog" aria-modal="true" aria-label="Chỉnh sửa thẻ ảnh">
				<div class="bk-studio-modal__card">
					<h3>Chỉnh sửa hình ảnh</h3>
					<p>Thay bằng ảnh khác, chỉnh chú thích, đổi danh mục, kích thước ô hoặc xoá ảnh này.</p>

					<div class="bk-edit-preview-row">
						<img src="" alt="" class="bk-edit-preview-thumb" id="bkEditPreviewImg" />
						<div class="bk-edit-preview-actions">
							<button type="button" class="btn btn--primary bk-btn-sm" id="bkReplaceImageBtn">
								Thay bằng ảnh khác
							</button>
							<span style="font-size:0.75rem; color:var(--bk-text-muted);">Hỗ trợ JPG, PNG, WebP</span>
						</div>
					</div>

					<div class="bk-studio-field">
						<label for="bkEditItemTitle">Tiêu đề ảnh</label>
						<input type="text" id="bkEditItemTitle" class="bk-studio-input" placeholder="Nhập chú thích ảnh..." />
					</div>

					<div class="bk-studio-row">
						<div class="bk-studio-field" style="margin-bottom:0;">
							<label for="bkEditItemCategory">Danh mục</label>
							<select id="bkEditItemCategory" class="bk-studio-select">
								${buildCategoryOptions("fleet")}
							</select>
						</div>
						<div class="bk-studio-field" style="margin-bottom:0;">
							<label for="bkEditItemSpan">Kích thước ô</label>
							<select id="bkEditItemSpan" class="bk-studio-select">
								<option value="1x1">1×1 (Tiêu chuẩn)</option>
								<option value="2x1">2×1 (Rộng ngang)</option>
								<option value="1x2">1×2 (Cao dọc)</option>
								<option value="2x2">2×2 (Nổi bật lớn)</option>
							</select>
						</div>
					</div>

					<div class="bk-move-row">
						<button type="button" class="btn bk-btn-sm bk-btn-ghost" id="bkMovePrevBtn">← Lên trước</button>
						<button type="button" class="btn bk-btn-sm bk-btn-ghost" id="bkMoveNextBtn">Ra sau →</button>
					</div>

					<div class="bk-studio-modal__footer">
						<button type="button" class="btn bk-btn-sm bk-btn-danger" id="bkDeleteItemBtn">Xoá ảnh</button>
						<div class="bk-studio-modal__footer-right">
							<button type="button" class="btn bk-btn-sm bk-btn-ghost" id="bkEditItemCancel">Đóng</button>
							<button type="button" class="btn btn--primary bk-btn-sm" id="bkEditItemSave">Lưu thay đổi</button>
						</div>
					</div>
				</div>
			</div>

			<!-- Modal 2: Edit Featured Slot (1 Video + 3 Images) -->
			<div class="bk-studio-modal" id="bkFeaturedModal" role="dialog" aria-modal="true" aria-label="Chỉnh sửa phân cảnh tiêu biểu">
				<div class="bk-studio-modal__card">
					<h3 id="bkFeaturedModalHeading">Chỉnh sửa phân cảnh tiêu biểu</h3>
					<p id="bkFeaturedModalDesc">Thay file mới, chỉnh nhãn, tiêu đề, mô tả hoặc xoá phân cảnh này.</p>

					<div class="bk-edit-preview-row">
						<img src="" alt="" class="bk-edit-preview-thumb" id="bkFeaturedPreviewImg" style="display:none;" />
						<video muted playsinline preload="metadata" class="bk-edit-preview-thumb" id="bkFeaturedPreviewVid" style="display:none;"></video>
						<div class="bk-edit-preview-actions">
							<button type="button" class="btn btn--primary bk-btn-sm" id="bkFeaturedReplaceBtn">
								Thay file khác
							</button>
							<span style="font-size:0.75rem; color:var(--bk-text-muted);" id="bkFeaturedReplaceHint"></span>
						</div>
					</div>

					<div class="bk-studio-field">
						<label for="bkFeaturedTagInput">Nhãn góc trên (Tag)</label>
						<input type="text" id="bkFeaturedTagInput" class="bk-studio-input" placeholder="VD: Video • Tuyến Campuchia" />
					</div>

					<div class="bk-studio-field">
						<label for="bkFeaturedTitleInput">Tiêu đề hiển thị</label>
						<input type="text" id="bkFeaturedTitleInput" class="bk-studio-input" placeholder="Nhập tiêu đề..." />
					</div>

					<div class="bk-studio-field">
						<label for="bkFeaturedCaptionInput">Mô tả ngắn</label>
						<input type="text" id="bkFeaturedCaptionInput" class="bk-studio-input" placeholder="Nhập mô tả ngắn..." />
					</div>

					<div class="bk-studio-modal__footer">
						<button type="button" class="btn bk-btn-sm bk-btn-danger" id="bkFeaturedDeleteBtn">Xoá khỏi ô này</button>
						<div class="bk-studio-modal__footer-right">
							<button type="button" class="btn bk-btn-sm bk-btn-ghost" id="bkFeaturedCancelBtn">Đóng</button>
							<button type="button" class="btn btn--primary bk-btn-sm" id="bkFeaturedSaveBtn">Lưu thông tin</button>
						</div>
					</div>
				</div>
			</div>

			<!-- Modal 3: Admin Auth -->
			<div class="bk-studio-modal" id="bkAuthModal" role="dialog" aria-modal="true" aria-label="Xác thực quản trị">
				<div class="bk-studio-modal__card">
					<h3>Xác thực quyền chỉnh sửa</h3>
					<p>Nhập mã quản trị để tải lên hoặc chỉnh sửa thư viện hình ảnh &amp; video.</p>
					<div class="bk-studio-field">
						<label for="bkAuthTokenInput">Mã quản trị</label>
						<input type="password" id="bkAuthTokenInput" class="bk-studio-input" placeholder="Nhập mã quản trị..." />
					</div>
					<div class="bk-auth-err" id="bkAuthError"></div>
					<div class="bk-studio-modal__footer" style="justify-content:flex-end;">
						<button type="button" class="btn bk-btn-sm bk-btn-ghost" id="bkAuthCancel">Hủy</button>
						<button type="button" class="btn btn--primary bk-btn-sm" id="bkAuthSubmit">Xác nhận</button>
					</div>
				</div>
			</div>

			<div class="bk-toast-float" id="bkFloatToast" role="status" aria-live="polite"></div>
		`;
		document.body.appendChild(auxWrap);
	}

	// =========================================================================
	// 3. SHARED UTILITIES & R2 PUBLIC URL RESOLUTION
	// =========================================================================
	function showToast(message, type = "info", duration = 3600) {
		const el = document.getElementById("bkFloatToast");
		if (!el) return;
		if (state.toastTimer) window.clearTimeout(state.toastTimer);
		el.textContent = message;
		el.className = `bk-toast-float is-visible is-${type}`;
		state.toastTimer = window.setTimeout(() => {
			el.classList.remove("is-visible");
		}, duration);
	}

	function getAuthHeaders(extra = {}) {
		const headers = Object.assign({}, extra);
		if (state.adminToken) {
			headers["X-Admin-Token"] = state.adminToken;
		}
		return headers;
	}

	function runWithAuth(callback) {
		if (IS_READONLY) return;
		if (state.serverOnline && state.authRequired && !state.adminToken) {
			state.pendingAuthAction = callback;
			openAuthModal();
			return;
		}
		callback();
	}

	function resolvePublicMediaUrl(url, s3Key) {
		const cleanKey = String(s3Key || "").replace(/^\/+/, "");
		const cleanUrl = String(url || "").trim();
		if (
			MEDIA_BASE_URL &&
			cleanKey &&
			(!cleanUrl || cleanUrl.includes("X-Amz-Signature"))
		) {
			return `${MEDIA_BASE_URL}/${cleanKey}`;
		}
		return cleanUrl;
	}

	function normalizeManifestPayload(raw) {
		if (!raw || typeof raw !== "object") return null;

		// Supports both Flask API response ({ settings, items, featured })
		// and raw R2 gallery-layout.json ({ pages: { index: { settings, items } }, featured })
		const canonicalPage =
			raw.pages && raw.pages.index
				? raw.pages.index
				: { settings: raw.settings, items: raw.items };

		const settings = canonicalPage.settings || null;
		const items = Array.isArray(canonicalPage.items)
			? canonicalPage.items.map((it) =>
					Object.assign({}, it, {
						src: resolvePublicMediaUrl(it.src, it.s3Key),
					}),
				)
			: [];

		const featured =
			Array.isArray(raw.featured) && raw.featured.length === 4
				? raw.featured.map((sl) => {
						const copied = Object.assign({}, sl);
						if (copied.type === "video") {
							copied.videoSrc = resolvePublicMediaUrl(copied.videoSrc, copied.s3Key);
						} else {
							copied.src = resolvePublicMediaUrl(copied.src, copied.s3Key);
						}
						return copied;
					})
				: null;

		return { settings, items, featured };
	}

	function applyLayoutSettings(settings) {
		state.settings = Object.assign({}, state.settings, settings || {});
		galleryGrid.classList.add("has-custom-layout");
		galleryGrid.style.setProperty("--gallery-cols", String(state.settings.columns));
		galleryGrid.style.setProperty(
			"--gallery-aspect",
			state.settings.aspectRatio.replace("/", " / "),
		);
		galleryGrid.style.setProperty("--gallery-gap", `${state.settings.gap}px`);

		document.querySelectorAll("[data-setting-group]").forEach((group) => {
			const key = group.dataset.settingGroup;
			const val = String(state.settings[key]);
			group.querySelectorAll(".bk-seg-btn").forEach((btn) => {
				btn.classList.toggle("is-active", btn.dataset.val === val);
			});
		});
	}

	function getActiveFilter() {
		const activeBtn = document.querySelector(".filter-btn.is-active");
		return activeBtn ? activeBtn.dataset.filter || "all" : state.currentFilter;
	}

	function getUploadedItemEls() {
		return Array.from(galleryGrid.querySelectorAll(".gallery-item")).filter(
			(el) => el.dataset.broken !== "true",
		);
	}

	function slotHasMedia(slot) {
		if (!slot) return false;
		if (slot.type === "video") {
			return Boolean((slot.videoSrc || "").trim());
		}
		return Boolean((slot.src || "").trim());
	}

	function saveLocalCanonicalState() {
		try {
			const data = serializeCurrentGallery();
			data.featured = state.featuredSlots;
			localStorage.setItem(LOCAL_FALLBACK_KEY, JSON.stringify(data));
		} catch (e) {}
	}

	// =========================================================================
	// 4. FEATURED SHOWCASE (ADMIN UPLOAD + END-USER READ-ONLY VIEW)
	// =========================================================================
	function renderArchiveVideoSection() {
		const archiveCard = document.getElementById("archiveVideoCard");
		if (!archiveCard) return;

		const videoSlot = state.featuredSlots[0];
		const hasVideo = slotHasMedia(videoSlot);

		if (hasVideo) {
			archiveCard.innerHTML = `
				<div class="video-player-wrap">
					<video controls playsinline preload="metadata" src="${videoSlot.videoSrc}">
						Trình duyệt của bạn không hỗ trợ phát video HTML5.
					</video>
				</div>
				<div class="video-feature-body">
					<span class="video-tag">${videoSlot.tag || "Video thực tế"}</span>
					<h3>${videoSlot.title || "Video thực tế đội tàu Bình Khương"}</h3>
					<p>${videoSlot.caption || "Ghi hình thực tế hoạt động vận tải đường thủy nội địa và Campuchia."}</p>
				</div>
			`;
		} else {
			archiveCard.innerHTML = `
				<div class="bk-video-empty-card">
					<svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="#86efac" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>
					<h3 style="font-size:1.1rem; font-weight:800; color:#ffffff;">Video thực tế đang được cập nhật</h3>
					<p>${
						IS_ADMIN_HOST
							? "Video tiêu biểu khi được tải lên tại Trang chủ sẽ tự động hiển thị đồng bộ tại đây."
							: "Các thước phim hoạt động thực tế của đội tàu và cảng biển Bình Khương sẽ sớm được đăng tải."
					}</p>
					${
						IS_ADMIN_HOST
							? `<a href="index.html#doi-tau" class="btn btn--outline-white" style="margin-top:8px;">Về Trang chủ để tải video</a>`
							: ""
					}
				</div>
			`;
		}

		document.querySelectorAll("[data-video-count]").forEach((el) => {
			el.textContent = hasVideo ? "1" : "0";
		});
	}

	function renderFeaturedShowcase() {
		const featuredStage = document.getElementById("featuredStage");
		const featuredThumbs = document.getElementById("featuredThumbs");
		if (!featuredStage || !featuredThumbs) {
			renderArchiveVideoSection();
			return;
		}

		// In read-only mode, auto-select the first slot that actually has uploaded media
		if (IS_READONLY && !slotHasMedia(state.featuredSlots[state.activeFeaturedIndex])) {
			const firstFilledIdx = state.featuredSlots.findIndex(slotHasMedia);
			if (firstFilledIdx !== -1) {
				state.activeFeaturedIndex = firstFilledIdx;
			}
		}

		const summaryEl = document.querySelector("[data-playlist-summary]");
		if (summaryEl) {
			if (IS_READONLY) {
				const filledVideos = state.featuredSlots.filter(
					(s) => s.type === "video" && slotHasMedia(s),
				).length;
				const filledImgs = state.featuredSlots.filter(
					(s) => s.type !== "video" && slotHasMedia(s),
				).length;
				if (filledVideos > 0 && filledImgs > 0) {
					summaryEl.textContent = `${filledVideos} Video & ${filledImgs} hình ảnh tiêu biểu`;
				} else if (filledVideos > 0) {
					summaryEl.textContent = `${filledVideos} Video thực tế`;
				} else if (filledImgs > 0) {
					summaryEl.textContent = `${filledImgs} hình ảnh tiêu biểu`;
				} else {
					summaryEl.textContent = "Đang cập nhật tư liệu";
				}
			} else {
				summaryEl.textContent = "1 Video & 3 hình ảnh tiêu biểu";
			}
		}

		// Render thumbnails
		featuredThumbs.innerHTML = "";
		state.featuredSlots.forEach((slot, idx) => {
			const filled = slotHasMedia(slot);

			// In End-user read-only mode, hide empty upload slots completely
			if (IS_READONLY && !filled) return;

			const btn = document.createElement("button");
			btn.type = "button";
			btn.className = "playlist-thumb";
			btn.dataset.slotIndex = String(idx);
			if (idx === state.activeFeaturedIndex) {
				btn.classList.add("is-active");
			}

			const isUploadingThis = !IS_READONLY && state.featuredUploadingSlot === idx;

			if (isUploadingThis) {
				btn.classList.add("is-empty-thumb");
				btn.innerHTML = `<span class="bk-spinner" style="width:18px;height:18px;border-width:2px;"></span>`;
			} else if (!filled) {
				btn.classList.add("is-empty-thumb");
				btn.title =
					idx === 0 ? "Nhấn để tải Video tiêu biểu" : `Nhấn để tải Ảnh tiêu biểu #${idx}`;
				btn.innerHTML = `
					<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
					<span>${idx === 0 ? "Video" : `Ảnh ${idx}`}</span>
				`;
			} else if (slot.type === "video") {
				btn.title = slot.title || "Video tiêu biểu";
				btn.innerHTML = `
					<video muted playsinline preload="metadata" src="${slot.videoSrc}#t=0.5"></video>
					<span class="playlist-thumb__video-badge" aria-hidden="true">
						<span><svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg></span>
					</span>
				`;
			} else {
				btn.title = slot.title || `Ảnh tiêu biểu #${idx}`;
				btn.innerHTML = `<img src="${slot.src}" alt="${slot.title || ""}" loading="lazy" />`;
			}

			featuredThumbs.appendChild(btn);
		});

		// Render main #featuredStage
		const activeSlot =
			state.featuredSlots[state.activeFeaturedIndex] || state.featuredSlots[0];
		const activeFilled = slotHasMedia(activeSlot);
		const isUploadingActive =
			!IS_READONLY && state.featuredUploadingSlot === state.activeFeaturedIndex;

		featuredStage.classList.toggle("is-empty-slot", !activeFilled);
		featuredStage.classList.toggle("is-readonly-empty", IS_READONLY && !activeFilled);

		if (isUploadingActive) {
			featuredStage.innerHTML = `
				<div class="bk-featured-empty">
					<span class="bk-spinner" style="width:36px;height:36px;"></span>
					<div class="bk-featured-empty__title">Đang tải ${activeSlot.type === "video" ? "video" : "hình ảnh"} lên lưu trữ...</div>
					<div class="bk-featured-empty__hint">Vui lòng chờ trong giây lát.</div>
				</div>
			`;
			return;
		}

		if (!activeFilled) {
			if (IS_READONLY) {
				featuredStage.innerHTML = `
					<div class="bk-featured-empty">
						<span class="bk-featured-empty__icon" aria-hidden="true">
							<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>
						</span>
						<div class="bk-featured-empty__title">Tư liệu thực tế đang được cập nhật</div>
						<div class="bk-featured-empty__hint">Hình ảnh và video hoạt động mới nhất của đội tàu, đội xe Bình Khương sẽ sớm xuất hiện tại đây.</div>
					</div>
				`;
				return;
			}

			const isVid = activeSlot.type === "video";
			featuredStage.innerHTML = `
				<div class="bk-featured-empty">
					<span class="bk-featured-empty__icon" aria-hidden="true">
						${
							isVid
								? `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg>`
								: `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`
						}
					</span>
					<div class="bk-featured-empty__title">
						${isVid ? "Nhấn để tải lên Video tiêu biểu" : `Nhấn để tải lên Hình ảnh tiêu biểu #${activeSlot.slot}`}
					</div>
					<div class="bk-featured-empty__hint">
						${
							isVid
								? `Kéo thả hoặc chọn video MP4 / WebM / MOV (tối đa ${state.maxVideoUploadMb} MB)`
								: `Kéo thả hoặc chọn hình ảnh JPG / PNG / WebP (tối đa ${state.maxUploadMb} MB)`
						}
					</div>
				</div>
			`;
			return;
		}

		const mediaMarkup =
			activeSlot.type === "video"
				? `<video class="featured-video-preview" muted playsinline preload="metadata" src="${activeSlot.videoSrc}#t=0.5"></video>`
				: `<img id="featuredImg" src="${activeSlot.src}" alt="${activeSlot.title || ""}" />`;

		const actionIcon =
			activeSlot.type === "video"
				? `<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>`
				: `<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></svg>`;

		const topRightControl = IS_READONLY
			? `<span class="media-pill">${activeSlot.type === "video" ? "Nhấn để phát Video" : "Nhấn để phóng to"}</span>`
			: `<button type="button" class="bk-featured-edit-btn" id="bkFeaturedEditBtn" title="Thay file, sửa thông tin hoặc xoá">
					<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
					Sửa
				</button>`;

		featuredStage.innerHTML = `
			${mediaMarkup}
			<div class="showcase-stage__overlay">
				<div class="showcase-stage__top">
					<span class="media-pill">${activeSlot.tag || (activeSlot.type === "video" ? "Video tiêu biểu" : "Ảnh tiêu biểu")}</span>
					${topRightControl}
				</div>
				<div class="showcase-stage__bottom">
					<div>
						<h3 class="showcase-stage__title">${activeSlot.title || ""}</h3>
						<p class="showcase-stage__caption">${activeSlot.caption || ""}</p>
					</div>
					<span class="play-slot-btn" title="${activeSlot.type === "video" ? "Phát video toàn màn hình" : "Xem ảnh toàn màn hình"}">
						${actionIcon}
					</span>
				</div>
			</div>
		`;
	}

	async function uploadFeaturedSlotFile(slotIndex, file) {
		if (IS_READONLY || !file) return;
		const isVideo = slotIndex === 0;
		if (isVideo && !file.type.startsWith("video/")) {
			showToast("Ô đầu tiên dành cho Video (MP4, WebM, MOV).", "error");
			return;
		}
		if (!isVideo && !file.type.startsWith("image/")) {
			showToast("Ô này dành cho Hình ảnh (JPG, PNG, WebP).", "error");
			return;
		}

		if (!state.serverOnline || !state.s3Configured) {
			const previewUrl = URL.createObjectURL(file);
			const slot = state.featuredSlots[slotIndex];
			if (isVideo) {
				slot.videoSrc = previewUrl;
				slot.src = "";
			} else {
				slot.src = previewUrl;
				slot.videoSrc = "";
			}
			slot.title = file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ");
			state.activeFeaturedIndex = slotIndex;
			renderFeaturedShowcase();
			showToast("Đã xem trước trên trình duyệt (chạy server Python để lưu lên R2/S3).", "info");
			return;
		}

		state.activeFeaturedIndex = slotIndex;
		state.featuredUploadingSlot = slotIndex;
		renderFeaturedShowcase();

		const formData = new FormData();
		formData.append("file", file);

		try {
			const res = await fetch(`${API_BASE}/api/gallery/featured/${slotIndex}/upload`, {
				method: "POST",
				headers: getAuthHeaders(),
				body: formData,
			});
			const data = await res.json();
			if (!res.ok || !data.ok) {
				if (res.status === 401) {
					state.adminToken = "";
					sessionStorage.removeItem(STORAGE_TOKEN_KEY);
					state.pendingAuthAction = () => uploadFeaturedSlotFile(slotIndex, file);
					openAuthModal();
					return;
				}
				showToast(data.error || "Tải lên thất bại.", "error");
				return;
			}
			state.featuredSlots[slotIndex] = data.slot;
			saveLocalCanonicalState();
			showToast(
				isVideo
					? "Đã tải lên Video tiêu biểu thành công."
					: `Đã tải lên Hình ảnh tiêu biểu #${slotIndex} thành công.`,
				"success",
			);
			if (state.editingFeaturedSlotIndex === slotIndex) {
				openFeaturedEditModal(slotIndex);
			}
		} catch (err) {
			showToast(`Lỗi kết nối khi tải lên: ${err.message}`, "error");
		} finally {
			state.featuredUploadingSlot = null;
			renderFeaturedShowcase();
		}
	}

	async function saveFeaturedSlotMeta(slotIndex, tag, title, caption) {
		const slot = state.featuredSlots[slotIndex];
		if (!slot) return;
		slot.tag = tag || slot.tag;
		slot.title = title || slot.title;
		slot.caption = caption || slot.caption;

		if (state.serverOnline && state.s3Configured) {
			try {
				const res = await fetch(`${API_BASE}/api/gallery/featured/${slotIndex}`, {
					method: "PUT",
					headers: getAuthHeaders({ "Content-Type": "application/json" }),
					body: JSON.stringify({ tag: slot.tag, title: slot.title, caption: slot.caption }),
				});
				const data = await res.json();
				if (!res.ok || !data.ok) {
					if (res.status === 401) {
						state.adminToken = "";
						sessionStorage.removeItem(STORAGE_TOKEN_KEY);
						state.pendingAuthAction = () =>
							saveFeaturedSlotMeta(slotIndex, tag, title, caption);
						openAuthModal();
						return;
					}
					showToast(data.error || "Không thể lưu thông tin.", "error");
					return;
				}
				state.featuredSlots[slotIndex] = data.slot;
			} catch (err) {
				showToast(`Lỗi kết nối: ${err.message}`, "error");
				return;
			}
		}

		saveLocalCanonicalState();
		renderFeaturedShowcase();
		showToast("Đã cập nhật thông tin phân cảnh tiêu biểu.", "success");
	}

	async function deleteFeaturedSlot(slotIndex) {
		if (state.serverOnline && state.s3Configured) {
			try {
				const res = await fetch(`${API_BASE}/api/gallery/featured/${slotIndex}`, {
					method: "DELETE",
					headers: getAuthHeaders(),
				});
				const data = await res.json();
				if (!res.ok || !data.ok) {
					if (res.status === 401) {
						state.adminToken = "";
						sessionStorage.removeItem(STORAGE_TOKEN_KEY);
						state.pendingAuthAction = () => deleteFeaturedSlot(slotIndex);
						openAuthModal();
						return;
					}
					showToast(data.error || "Không thể xoá phân cảnh.", "error");
					return;
				}
				state.featuredSlots[slotIndex] = data.slot;
			} catch (err) {
				showToast(`Lỗi khi xoá phân cảnh: ${err.message}`, "error");
				return;
			}
		} else {
			state.featuredSlots[slotIndex] = createDefaultFeaturedSlots()[slotIndex];
		}

		saveLocalCanonicalState();
		renderFeaturedShowcase();
		showToast("Đã xoá nội dung phân cảnh tiêu biểu.", "success");
	}

	function openFeaturedEditModal(slotIndex) {
		state.editingFeaturedSlotIndex = slotIndex;
		const slot = state.featuredSlots[slotIndex];
		if (!slot) return;

		const modal = document.getElementById("bkFeaturedModal");
		const heading = document.getElementById("bkFeaturedModalHeading");
		const imgPrev = document.getElementById("bkFeaturedPreviewImg");
		const vidPrev = document.getElementById("bkFeaturedPreviewVid");
		const replaceBtn = document.getElementById("bkFeaturedReplaceBtn");
		const replaceHint = document.getElementById("bkFeaturedReplaceHint");
		const tagInput = document.getElementById("bkFeaturedTagInput");
		const titleInput = document.getElementById("bkFeaturedTitleInput");
		const captionInput = document.getElementById("bkFeaturedCaptionInput");

		const isVid = slot.type === "video";
		heading.textContent = isVid
			? "Chỉnh sửa Video tiêu biểu"
			: `Chỉnh sửa Hình ảnh tiêu biểu #${slotIndex}`;
		replaceBtn.textContent = isVid ? "Thay bằng video khác" : "Thay bằng ảnh khác";
		replaceHint.textContent = isVid
			? `MP4 / WebM / MOV • Tối đa ${state.maxVideoUploadMb} MB`
			: `JPG / PNG / WebP • Tối đa ${state.maxUploadMb} MB`;

		if (isVid) {
			imgPrev.style.display = "none";
			vidPrev.style.display = "block";
			vidPrev.src = slot.videoSrc || "";
		} else {
			vidPrev.style.display = "none";
			imgPrev.style.display = "block";
			imgPrev.src = slot.src || "";
		}

		tagInput.value = slot.tag || "";
		titleInput.value = slot.title || "";
		captionInput.value = slot.caption || "";

		modal.classList.add("is-open");
	}

	function closeFeaturedEditModal() {
		const modal = document.getElementById("bkFeaturedModal");
		if (modal) modal.classList.remove("is-open");
		state.editingFeaturedSlotIndex = null;
	}

	function triggerFeaturedUploadPicker(slotIndex) {
		runWithAuth(() => {
			const inputEl =
				slotIndex === 0
					? document.getElementById("bkFeaturedVideoInput")
					: document.getElementById("bkFeaturedImageInput");
			if (!inputEl) return;
			inputEl.dataset.slotIndex = String(slotIndex);
			inputEl.value = "";
			inputEl.click();
		});
	}

	// =========================================================================
	// 5. GALLERY GRID ITEMS & INLINE UPLOAD SLOTS
	// =========================================================================
	function ensureCardEditChrome(itemEl, index = 0) {
		if (!itemEl.dataset.itemId) {
			itemEl.dataset.itemId = `item-${PAGE_NAME}-${Date.now()}-${index}`;
		}
		if (!itemEl.dataset.span) itemEl.dataset.span = "1x1";

		if (IS_READONLY) {
			itemEl.draggable = false;
			return;
		}

		if (!itemEl.querySelector(".bk-card-edit-btn")) {
			const editBtn = document.createElement("button");
			editBtn.type = "button";
			editBtn.className = "bk-card-edit-btn";
			editBtn.title = "Chỉnh sửa, thay ảnh hoặc xoá";
			editBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg> Sửa`;
			itemEl.appendChild(editBtn);
		}

		if (!itemEl.querySelector(".bk-card-drag-badge")) {
			const dragBadge = document.createElement("span");
			dragBadge.className = "bk-card-drag-badge";
			dragBadge.textContent = "⋮⋮ Kéo";
			itemEl.appendChild(dragBadge);
		}

		itemEl.draggable = state.reorderEnabled;
	}

	function createGalleryFigureElement(item, index = 0) {
		const figure = document.createElement("figure");
		figure.className = "gallery-item is-revealed reveal-done";
		figure.dataset.category = item.category || "fleet";
		figure.dataset.itemId = item.id || `item-${Date.now()}-${index}`;
		figure.dataset.span = item.span || "1x1";
		if (item.s3Key) {
			figure.dataset.s3Key = item.s3Key;
		}

		const img = document.createElement("img");
		img.src = item.src;
		img.alt = item.title || "Hình ảnh Bình Khương";
		img.loading = "lazy";

		const figcaption = document.createElement("figcaption");
		figcaption.className = "gallery-item__caption";

		const catSpan = document.createElement("span");
		catSpan.className = "gallery-item__cat";
		catSpan.textContent =
			item.categoryLabel || CATEGORY_MAP[item.category] || "Đội tàu";

		const titleSpan = document.createElement("span");
		titleSpan.className = "gallery-item__title";
		titleSpan.textContent = item.title || "Hoạt động Bình Khương";

		figcaption.appendChild(catSpan);
		figcaption.appendChild(titleSpan);
		figure.appendChild(img);
		figure.appendChild(figcaption);

		ensureCardEditChrome(figure, index);
		return figure;
	}

	function serializeCurrentGallery() {
		const items = getUploadedItemEls()
			.map((el, idx) => {
				const img = el.querySelector("img");
				const cat = el.dataset.category || "fleet";
				return {
					id: el.dataset.itemId || `item-index-${idx + 1}`,
					src: img ? img.getAttribute("src") || "" : "",
					s3Key: el.dataset.s3Key || "",
					category: cat,
					categoryLabel:
						el.querySelector(".gallery-item__cat")?.textContent?.trim() ||
						CATEGORY_MAP[cat] ||
						cat,
					title:
						el.querySelector(".gallery-item__title")?.textContent?.trim() || "",
					span: el.dataset.span || "1x1",
				};
			})
			.filter((it) => Boolean(it.src));

		return {
			page: "index",
			settings: Object.assign({}, state.settings),
			items,
		};
	}

	function syncInlineSlotsAndEmptyState() {
		state.currentFilter = getActiveFilter();

		galleryGrid
			.querySelectorAll(".gallery-upload-slot, .bk-all-empty, .gallery-empty")
			.forEach((n) => n.remove());

		const uploadedItems = getUploadedItemEls();

		// READ-ONLY MODE (Public domain end-users OR thu-vien.html)
		if (IS_READONLY) {
			const matchingCount = uploadedItems.filter(
				(el) =>
					state.currentFilter === "all" ||
					el.dataset.category === state.currentFilter,
			).length;

			if (matchingCount === 0) {
				const emptyBox = document.createElement("div");
				emptyBox.className = "bk-all-empty";
				const catName =
					state.currentFilter === "all"
						? "Thư viện hình ảnh"
						: `Danh mục ${CATEGORY_SHORT_LABELS[state.currentFilter] || ""}`;

				if (IS_ADMIN_HOST && PAGE_NAME === "thu-vien") {
					emptyBox.innerHTML = `
						<div class="bk-all-empty__title">${catName} hiện chưa có hình ảnh nào</div>
						<p class="bk-all-empty__desc">
							Các hình ảnh sau khi được tải lên tại Trang chủ sẽ tự động hiển thị đồng bộ tại trang Thư viện này.
						</p>
						<a href="index.html#doi-tau" class="btn btn--primary bk-btn-sm">Đi tới Trang chủ để tải ảnh</a>
					`;
				} else {
					emptyBox.innerHTML = `
						<div class="bk-all-empty__title">${catName} đang được cập nhật</div>
						<p class="bk-all-empty__desc" style="margin-bottom:0;">
							Hình ảnh thực tế hoạt động của đội tàu, đội xe và cảng biển Công ty TNHH Bình Khương sẽ sớm được đăng tải tại mục này.
						</p>
					`;
				}
				galleryGrid.appendChild(emptyBox);
			}
			return;
		}

		// EDITABLE ADMIN MODE (index.html on admin host)
		if (state.currentFilter === "all") {
			if (uploadedItems.length === 0) {
				const emptyBox = document.createElement("div");
				emptyBox.className = "bk-all-empty";
				const chipsHtml = Object.entries(CATEGORY_SHORT_LABELS)
					.map(
						([catKey, label]) =>
							`<button type="button" class="bk-all-empty__chip" data-jump-category="${catKey}">+ ${label}</button>`,
					)
					.join("");

				emptyBox.innerHTML = `
					<div class="bk-all-empty__title">Mục Tất cả hiện chưa có hình ảnh nào</div>
					<p class="bk-all-empty__desc">
						Chọn một danh mục bên dưới để mở thẻ trống và tải ảnh lên. Toàn bộ ảnh tải vào các danh mục sẽ tự động được tổng hợp tại mục <strong>Tất cả</strong> và đồng bộ sang trang Thư viện.
					</p>
					<div class="bk-all-empty__chips">${chipsHtml}</div>
				`;
				galleryGrid.appendChild(emptyBox);
			}
		} else {
			const catLabel = CATEGORY_SHORT_LABELS[state.currentFilter] || "danh mục này";
			const catCount = uploadedItems.filter(
				(el) => el.dataset.category === state.currentFilter,
			).length;

			const uploadCard = document.createElement("button");
			uploadCard.type = "button";
			uploadCard.className = "gallery-upload-slot";
			uploadCard.dataset.uploadCategory = state.currentFilter;
			uploadCard.setAttribute("aria-label", `Tải ảnh lên mục ${catLabel}`);

			if (state.isUploading) {
				uploadCard.classList.add("is-uploading");
				uploadCard.innerHTML = `
					<span class="bk-spinner" aria-hidden="true"></span>
					<span class="gallery-upload-slot__title">Đang tải ảnh lên...</span>
					<span class="gallery-upload-slot__hint">Vui lòng chờ trong giây lát</span>
				`;
			} else {
				uploadCard.innerHTML = `
					<span class="gallery-upload-slot__icon" aria-hidden="true">
						<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
					</span>
					<span class="gallery-upload-slot__title">${catCount === 0 ? "Nhấn để tải ảnh lên" : "Thêm ảnh mới"}</span>
					<span class="gallery-upload-slot__hint">Kéo thả hoặc chọn ảnh cho <strong>${catLabel}</strong></span>
				`;
			}

			galleryGrid.appendChild(uploadCard);
		}
	}

	function renderItemsIntoGrid(items) {
		if (!Array.isArray(items)) return;
		galleryGrid.innerHTML = "";
		items.forEach((item, index) => {
			galleryGrid.appendChild(createGalleryFigureElement(item, index));
		});
		const activeFilterBtn = document.querySelector(".filter-btn.is-active");
		if (activeFilterBtn) {
			activeFilterBtn.click();
		} else {
			syncInlineSlotsAndEmptyState();
		}
	}

	function applyNormalizedData(normalized) {
		if (!normalized) return;
		if (normalized.featured) {
			state.featuredSlots = normalized.featured;
		}
		if (normalized.settings) {
			applyLayoutSettings(normalized.settings);
		}
		if (Array.isArray(normalized.items)) {
			renderItemsIntoGrid(normalized.items);
		} else {
			syncInlineSlotsAndEmptyState();
		}
		renderFeaturedShowcase();
	}

	// =========================================================================
	// 6. DATA LOADING: DIRECT R2 MANIFEST (END-USER) vs FLASK API (ADMIN)
	// =========================================================================
	async function fetchDirectR2Manifest() {
		if (!MANIFEST_URL) return false;
		try {
			const sep = MANIFEST_URL.includes("?") ? "&" : "?";
			const res = await fetch(`${MANIFEST_URL}${sep}t=${Date.now()}`, {
				cache: "no-store",
			});
			if (!res.ok) return false;
			const raw = await res.json();
			const normalized = normalizeManifestPayload(raw);
			if (!normalized) return false;
			applyNormalizedData(normalized);
			return true;
		} catch (err) {
			return false;
		}
	}

	async function fetchBackendConfigAndGallery() {
		// End-user public domain: fetch gallery-layout.json directly from Cloudflare R2 (no Flask backend required!)
		if (!IS_ADMIN_HOST) {
			const loadedFromR2 = await fetchDirectR2Manifest();
			if (loadedFromR2) return;

			// Fallback to /api/gallery if site happens to be served by Flask on a custom domain
			try {
				const galRes = await fetch(
					`${API_BASE}/api/gallery?page=${encodeURIComponent(PAGE_NAME)}`,
					{ cache: "no-store" },
				);
				if (galRes.ok) {
					const galData = await galRes.json();
					if (galData.ok) {
						applyNormalizedData(normalizeManifestPayload(galData));
						return;
					}
				}
			} catch (e) {}

			loadLocalFallbackIfPresent();
			renderFeaturedShowcase();
			syncInlineSlotsAndEmptyState();
			return;
		}

		// Admin host (admin.tenmien.vn / localhost): talk to Flask backend API
		try {
			const cfgRes = await fetch(`${API_BASE}/api/gallery/config`, {
				cache: "no-store",
			});
			if (!cfgRes.ok) throw new Error("Backend unavailable");
			const cfg = await cfgRes.json();

			state.serverOnline = true;
			state.s3Configured = Boolean(cfg.s3Configured);
			state.authRequired = Boolean(cfg.authRequired);
			state.maxUploadMb = cfg.maxUploadMb || 10;
			state.maxVideoUploadMb = cfg.maxVideoUploadMb || 50;

			if (!state.s3Configured) {
				loadLocalFallbackIfPresent();
				renderFeaturedShowcase();
				syncInlineSlotsAndEmptyState();
				return;
			}

			const galRes = await fetch(
				`${API_BASE}/api/gallery?page=${encodeURIComponent(PAGE_NAME)}`,
				{ cache: "no-store" },
			);
			if (!galRes.ok) {
				renderFeaturedShowcase();
				syncInlineSlotsAndEmptyState();
				return;
			}
			const galData = await galRes.json();
			if (galData.ok) {
				applyNormalizedData(normalizeManifestPayload(galData));
			}
		} catch (err) {
			state.serverOnline = false;
			const loadedFromR2 = await fetchDirectR2Manifest();
			if (!loadedFromR2) {
				loadLocalFallbackIfPresent();
				renderFeaturedShowcase();
				syncInlineSlotsAndEmptyState();
			}
		}
	}

	function loadLocalFallbackIfPresent() {
		try {
			const raw = localStorage.getItem(LOCAL_FALLBACK_KEY);
			if (!raw) return;
			const saved = JSON.parse(raw);
			applyNormalizedData(normalizeManifestPayload(saved));
		} catch (e) {}
	}

	async function uploadFilesToCategory(fileList, category) {
		if (IS_READONLY) return;
		const files = Array.from(fileList || []).filter((f) =>
			f.type.startsWith("image/"),
		);
		if (!files.length) {
			showToast("Vui lòng chọn file ảnh hợp lệ (JPG, PNG, WebP).", "error");
			return;
		}

		if (!state.serverOnline || !state.s3Configured) {
			const readerPromises = files.map(
				(file, idx) =>
					new Promise((resolve) => {
						const reader = new FileReader();
						reader.onload = () =>
							resolve({
								id: `local-${Date.now()}-${idx}`,
								src: reader.result,
								s3Key: "",
								category,
								categoryLabel: CATEGORY_MAP[category] || category,
								title: file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " "),
								span: "1x1",
							});
						reader.readAsDataURL(file);
					}),
			);
			const localItems = await Promise.all(readerPromises);
			const uploadSlot = galleryGrid.querySelector(".gallery-upload-slot");
			localItems.forEach((item, idx) => {
				const fig = createGalleryFigureElement(item, idx);
				if (uploadSlot) {
					galleryGrid.insertBefore(fig, uploadSlot);
				} else {
					galleryGrid.appendChild(fig);
				}
			});
			saveLocalCanonicalState();
			syncInlineSlotsAndEmptyState();
			showToast(`Đã thêm ${localItems.length} ảnh ở chế độ xem trước.`, "info");
			return;
		}

		state.isUploading = true;
		syncInlineSlotsAndEmptyState();

		const formData = new FormData();
		formData.append("page", "index");
		formData.append("category", category);
		formData.append("span", "1x1");
		files.forEach((file) => formData.append("files", file));

		try {
			const res = await fetch(`${API_BASE}/api/gallery/upload`, {
				method: "POST",
				headers: getAuthHeaders(),
				body: formData,
			});
			const data = await res.json();

			if (!res.ok || !data.ok) {
				if (res.status === 401) {
					state.adminToken = "";
					sessionStorage.removeItem(STORAGE_TOKEN_KEY);
					state.pendingAuthAction = () => uploadFilesToCategory(files, category);
					openAuthModal();
					return;
				}
				const details =
					Array.isArray(data.details) && data.details.length
						? ` (${data.details.join("; ")})`
						: "";
				showToast((data.error || "Tải ảnh lên thất bại.") + details, "error");
				return;
			}

			const uploadedList = data.uploaded || [];
			const uploadSlot = galleryGrid.querySelector(".gallery-upload-slot");
			uploadedList.forEach((item, idx) => {
				const fig = createGalleryFigureElement(item, idx);
				if (uploadSlot) {
					galleryGrid.insertBefore(fig, uploadSlot);
				} else {
					galleryGrid.appendChild(fig);
				}
			});

			await persistLayout(true);
			showToast(
				`Đã tải lên ${uploadedList.length} ảnh vào mục ${CATEGORY_SHORT_LABELS[category] || category}.`,
				"success",
			);
		} catch (err) {
			showToast(`Lỗi kết nối khi tải ảnh: ${err.message}`, "error");
		} finally {
			state.isUploading = false;
			syncInlineSlotsAndEmptyState();
		}
	}

	async function replaceItemImage(itemEl, file) {
		if (IS_READONLY || !itemEl || !file) return;
		const replaceBtn = document.getElementById("bkReplaceImageBtn");
		const previewImg = document.getElementById("bkEditPreviewImg");

		if (!state.serverOnline || !state.s3Configured) {
			const reader = new FileReader();
			reader.onload = async () => {
				const img = itemEl.querySelector("img");
				if (img) img.src = reader.result;
				if (previewImg) previewImg.src = reader.result;
				saveLocalCanonicalState();
				showToast("Đã thay ảnh ở chế độ xem trước.", "info");
			};
			reader.readAsDataURL(file);
			return;
		}

		const itemId = itemEl.dataset.itemId || "";
		const category = itemEl.dataset.category || "fleet";
		const oldS3Key = itemEl.dataset.s3Key || "";

		const formData = new FormData();
		formData.append("category", category);
		formData.append("oldS3Key", oldS3Key);
		formData.append("file", file);

		replaceBtn.disabled = true;
		replaceBtn.textContent = "Đang thay ảnh...";

		try {
			const res = await fetch(
				`${API_BASE}/api/gallery/items/${encodeURIComponent(itemId)}/replace`,
				{
					method: "POST",
					headers: getAuthHeaders(),
					body: formData,
				},
			);
			const data = await res.json();

			if (!res.ok || !data.ok) {
				if (res.status === 401) {
					state.adminToken = "";
					sessionStorage.removeItem(STORAGE_TOKEN_KEY);
					state.pendingAuthAction = () => replaceItemImage(itemEl, file);
					openAuthModal();
					return;
				}
				showToast(data.error || "Không thể thay ảnh mới.", "error");
				return;
			}

			const img = itemEl.querySelector("img");
			if (img) img.src = data.src;
			if (previewImg) previewImg.src = data.src;
			itemEl.dataset.s3Key = data.s3Key || "";
			delete itemEl.dataset.broken;
			itemEl.classList.remove("is-broken");

			await persistLayout(true);
			showToast("Đã thay bằng ảnh mới thành công.", "success");
		} catch (err) {
			showToast(`Lỗi khi thay ảnh: ${err.message}`, "error");
		} finally {
			replaceBtn.disabled = false;
			replaceBtn.textContent = "Thay bằng ảnh khác";
		}
	}

	async function persistLayout(silent = false) {
		if (IS_READONLY) return;
		const payload = serializeCurrentGallery();
		saveLocalCanonicalState();

		if (!state.serverOnline || !state.s3Configured) {
			if (!silent) showToast("Đã lưu bố cục trên trình duyệt.", "info");
			return;
		}

		const saveBtn = document.getElementById("bkSaveLayoutBtn");
		if (saveBtn) saveBtn.disabled = true;

		try {
			const res = await fetch(`${API_BASE}/api/gallery/layout`, {
				method: "PUT",
				headers: getAuthHeaders({ "Content-Type": "application/json" }),
				body: JSON.stringify(payload),
			});
			const data = await res.json();
			if (!res.ok || !data.ok) {
				if (res.status === 401) {
					state.adminToken = "";
					sessionStorage.removeItem(STORAGE_TOKEN_KEY);
					state.pendingAuthAction = () => persistLayout(silent);
					openAuthModal();
					return;
				}
				showToast(data.error || "Không thể lưu bố cục.", "error");
				return;
			}
			if (!silent) {
				showToast("Đã lưu thay đổi bố cục thành công.", "success");
			}
		} catch (err) {
			showToast(`Lỗi kết nối khi lưu bố cục: ${err.message}`, "error");
		} finally {
			if (saveBtn) saveBtn.disabled = false;
		}
	}

	async function deleteItem(itemEl) {
		if (IS_READONLY || !itemEl) return;
		const itemId = itemEl.dataset.itemId || "";
		const s3Key = itemEl.dataset.s3Key || "";

		if (state.serverOnline && state.s3Configured && itemId) {
			try {
				const qs = new URLSearchParams();
				if (s3Key) qs.set("s3Key", s3Key);
				const queryStr = qs.toString() ? `?${qs.toString()}` : "";
				const res = await fetch(
					`${API_BASE}/api/gallery/items/${encodeURIComponent(itemId)}${queryStr}`,
					{
						method: "DELETE",
						headers: getAuthHeaders(),
					},
				);
				const data = await res.json();
				if (!res.ok || !data.ok) {
					if (res.status === 401) {
						state.adminToken = "";
						sessionStorage.removeItem(STORAGE_TOKEN_KEY);
						state.pendingAuthAction = () => deleteItem(itemEl);
						openAuthModal();
						return;
					}
					showToast(data.error || "Không thể xoá ảnh.", "error");
					return;
				}
				itemEl.remove();
				saveLocalCanonicalState();
				syncInlineSlotsAndEmptyState();
				showToast("Đã xoá ảnh đồng bộ trên cả Trang chủ và Thư viện.", "success");
				return;
			} catch (err) {
				showToast(`Lỗi khi xoá ảnh: ${err.message}`, "error");
				return;
			}
		}

		itemEl.remove();
		saveLocalCanonicalState();
		syncInlineSlotsAndEmptyState();
		showToast("Đã xoá ảnh khỏi thư viện.", "info");
	}

	// =========================================================================
	// 7. MODALS & EVENTS
	// =========================================================================
	function openEditItemModal(itemEl) {
		state.editingItemEl = itemEl;
		const modal = document.getElementById("bkEditItemModal");
		const previewImg = document.getElementById("bkEditPreviewImg");
		const titleInput = document.getElementById("bkEditItemTitle");
		const catSelect = document.getElementById("bkEditItemCategory");
		const spanSelect = document.getElementById("bkEditItemSpan");

		const imgEl = itemEl.querySelector("img");
		previewImg.src = imgEl ? imgEl.getAttribute("src") || "" : "";
		previewImg.alt = imgEl ? imgEl.alt || "" : "";
		titleInput.value =
			itemEl.querySelector(".gallery-item__title")?.textContent?.trim() || "";
		catSelect.value = itemEl.dataset.category || "fleet";
		spanSelect.value = itemEl.dataset.span || "1x1";

		modal.classList.add("is-open");
	}

	function closeEditItemModal() {
		document.getElementById("bkEditItemModal").classList.remove("is-open");
		state.editingItemEl = null;
	}

	function openAuthModal() {
		const modal = document.getElementById("bkAuthModal");
		const input = document.getElementById("bkAuthTokenInput");
		const errEl = document.getElementById("bkAuthError");
		errEl.className = "bk-auth-err";
		input.value = state.adminToken || "";
		modal.classList.add("is-open");
		input.focus();
	}

	function closeAuthModal() {
		document.getElementById("bkAuthModal").classList.remove("is-open");
		state.pendingAuthAction = null;
	}

	function bindEvents() {
		// 1) Always sync empty states when filter buttons are clicked (both Admin & End-user)
		document.querySelectorAll(".filter-btn").forEach((btn) => {
			btn.addEventListener("click", () => {
				window.requestAnimationFrame(syncInlineSlotsAndEmptyState);
			});
		});

		// 2) Featured Showcase view interactions (works in BOTH Admin & End-user modes!)
		const featuredStage = document.getElementById("featuredStage");
		const featuredThumbs = document.getElementById("featuredThumbs");

		if (featuredThumbs) {
			featuredThumbs.addEventListener("click", (e) => {
				const btn = e.target.closest(".playlist-thumb");
				if (!btn) return;
				const idx = parseInt(btn.dataset.slotIndex, 10);
				if (Number.isNaN(idx)) return;

				state.activeFeaturedIndex = idx;
				renderFeaturedShowcase();

				if (!IS_READONLY && !slotHasMedia(state.featuredSlots[idx])) {
					triggerFeaturedUploadPicker(idx);
				}
			});
		}

		if (featuredStage) {
			featuredStage.addEventListener("click", (e) => {
				const editBtn = e.target.closest("#bkFeaturedEditBtn");
				if (editBtn && !IS_READONLY) {
					e.preventDefault();
					e.stopPropagation();
					runWithAuth(() => openFeaturedEditModal(state.activeFeaturedIndex));
					return;
				}

				const activeSlot = state.featuredSlots[state.activeFeaturedIndex];
				if (!slotHasMedia(activeSlot)) {
					if (!IS_READONLY) {
						triggerFeaturedUploadPicker(state.activeFeaturedIndex);
					}
					return;
				}

				if (typeof window.BKOpenLightbox === "function") {
					const filledItems = state.featuredSlots
						.filter(slotHasMedia)
						.map((sl) => ({
							slot: sl.slot,
							type: sl.type,
							videoSrc: sl.videoSrc || "",
							src: sl.src || "",
							title: sl.title || "",
						}));
					const startIdx = filledItems.findIndex(
						(x) => x.slot === activeSlot.slot,
					);
					window.BKOpenLightbox(filledItems, Math.max(startIdx, 0));
				}
			});

			featuredStage.addEventListener("keydown", (e) => {
				if (e.key === "Enter" || e.key === " ") {
					e.preventDefault();
					featuredStage.click();
				}
			});
		}

		// Stop here for End-user / Read-only mode
		if (IS_READONLY) return;

		// 3) Admin-only Featured Showcase upload & edit events
		const featuredVideoInput = document.getElementById("bkFeaturedVideoInput");
		const featuredImageInput = document.getElementById("bkFeaturedImageInput");

		if (featuredThumbs) {
			featuredThumbs.addEventListener("dragover", (e) => {
				const btn = e.target.closest(".playlist-thumb");
				if (!btn) return;
				e.preventDefault();
				btn.classList.add("is-dragover");
			});
			featuredThumbs.addEventListener("dragleave", (e) => {
				const btn = e.target.closest(".playlist-thumb");
				if (btn) btn.classList.remove("is-dragover");
			});
			featuredThumbs.addEventListener("drop", (e) => {
				const btn = e.target.closest(".playlist-thumb");
				if (!btn) return;
				e.preventDefault();
				btn.classList.remove("is-dragover");
				const idx = parseInt(btn.dataset.slotIndex, 10);
				if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
					const file = e.dataTransfer.files[0];
					runWithAuth(() => uploadFeaturedSlotFile(idx, file));
				}
			});
		}

		if (featuredStage) {
			featuredStage.addEventListener("dragover", (e) => {
				e.preventDefault();
				featuredStage.classList.add("is-dragover");
			});
			featuredStage.addEventListener("dragleave", () => {
				featuredStage.classList.remove("is-dragover");
			});
			featuredStage.addEventListener("drop", (e) => {
				e.preventDefault();
				featuredStage.classList.remove("is-dragover");
				if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
					const file = e.dataTransfer.files[0];
					runWithAuth(() =>
						uploadFeaturedSlotFile(state.activeFeaturedIndex, file),
					);
				}
			});
		}

		if (featuredVideoInput) {
			featuredVideoInput.addEventListener("change", () => {
				if (featuredVideoInput.files && featuredVideoInput.files[0]) {
					uploadFeaturedSlotFile(0, featuredVideoInput.files[0]);
				}
				featuredVideoInput.value = "";
			});
		}

		if (featuredImageInput) {
			featuredImageInput.addEventListener("change", () => {
				const idx = parseInt(featuredImageInput.dataset.slotIndex || "1", 10);
				if (featuredImageInput.files && featuredImageInput.files[0]) {
					uploadFeaturedSlotFile(idx, featuredImageInput.files[0]);
				}
				featuredImageInput.value = "";
			});
		}

		document.getElementById("bkFeaturedReplaceBtn").addEventListener("click", () => {
			if (state.editingFeaturedSlotIndex === null) return;
			triggerFeaturedUploadPicker(state.editingFeaturedSlotIndex);
		});
		document.getElementById("bkFeaturedDeleteBtn").addEventListener("click", async () => {
			if (state.editingFeaturedSlotIndex === null) return;
			const idx = state.editingFeaturedSlotIndex;
			const label = idx === 0 ? "Video tiêu biểu" : `Hình ảnh tiêu biểu #${idx}`;
			if (!window.confirm(`Bạn có chắc muốn xoá ${label}?`)) return;
			closeFeaturedEditModal();
			await deleteFeaturedSlot(idx);
		});
		document.getElementById("bkFeaturedCancelBtn").addEventListener("click", closeFeaturedEditModal);
		document.getElementById("bkFeaturedModal").addEventListener("click", (e) => {
			if (e.target.id === "bkFeaturedModal") closeFeaturedEditModal();
		});
		document.getElementById("bkFeaturedSaveBtn").addEventListener("click", async () => {
			if (state.editingFeaturedSlotIndex === null) return;
			const idx = state.editingFeaturedSlotIndex;
			const tag = document.getElementById("bkFeaturedTagInput").value.trim();
			const title = document.getElementById("bkFeaturedTitleInput").value.trim();
			const caption = document.getElementById("bkFeaturedCaptionInput").value.trim();
			closeFeaturedEditModal();
			await saveFeaturedSlotMeta(idx, tag, title, caption);
		});

		// 4) Admin-only Main Gallery upload, edit & layout events
		const slotFileInput = document.getElementById("bkSlotFileInput");
		const replaceFileInput = document.getElementById("bkReplaceFileInput");

		galleryGrid.addEventListener("click", (e) => {
			const jumpChip = e.target.closest("[data-jump-category]");
			if (jumpChip) {
				e.preventDefault();
				e.stopPropagation();
				const targetBtn = document.querySelector(
					`.filter-btn[data-filter="${jumpChip.dataset.jumpCategory}"]`,
				);
				if (targetBtn) targetBtn.click();
				return;
			}

			const uploadSlot = e.target.closest(".gallery-upload-slot");
			if (uploadSlot) {
				e.preventDefault();
				e.stopPropagation();
				const cat = uploadSlot.dataset.uploadCategory;
				runWithAuth(() => {
					slotFileInput.dataset.targetCategory = cat;
					slotFileInput.value = "";
					slotFileInput.click();
				});
				return;
			}

			const editBtn = e.target.closest(".bk-card-edit-btn");
			if (editBtn) {
				e.preventDefault();
				e.stopPropagation();
				const itemEl = editBtn.closest(".gallery-item");
				if (!itemEl) return;
				runWithAuth(() => openEditItemModal(itemEl));
			}
		});

		slotFileInput.addEventListener("change", () => {
			const targetCategory =
				slotFileInput.dataset.targetCategory || getActiveFilter();
			if (slotFileInput.files && slotFileInput.files.length && targetCategory !== "all") {
				uploadFilesToCategory(slotFileInput.files, targetCategory);
			}
			slotFileInput.value = "";
		});

		galleryGrid.addEventListener("dragover", (e) => {
			const uploadSlot = e.target.closest(".gallery-upload-slot");
			if (uploadSlot && !state.draggedElement) {
				e.preventDefault();
				uploadSlot.classList.add("is-dragover");
				return;
			}
			if (state.reorderEnabled && state.draggedElement) {
				const targetEl = e.target.closest(".gallery-item");
				if (!targetEl || targetEl === state.draggedElement) return;
				e.preventDefault();
				e.dataTransfer.dropEffect = "move";
				galleryGrid
					.querySelectorAll(".gallery-item.is-drop-target")
					.forEach((el) => el.classList.remove("is-drop-target"));
				targetEl.classList.add("is-drop-target");
			}
		});

		galleryGrid.addEventListener("dragleave", (e) => {
			const uploadSlot = e.target.closest(".gallery-upload-slot");
			if (uploadSlot) uploadSlot.classList.remove("is-dragover");
			const targetEl = e.target.closest(".gallery-item");
			if (targetEl) targetEl.classList.remove("is-drop-target");
		});

		galleryGrid.addEventListener("drop", (e) => {
			const uploadSlot = e.target.closest(".gallery-upload-slot");
			if (uploadSlot && !state.draggedElement) {
				e.preventDefault();
				uploadSlot.classList.remove("is-dragover");
				const cat = uploadSlot.dataset.uploadCategory;
				if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
					const droppedFiles = Array.from(e.dataTransfer.files);
					runWithAuth(() => uploadFilesToCategory(droppedFiles, cat));
				}
				return;
			}

			if (state.reorderEnabled && state.draggedElement) {
				const targetEl = e.target.closest(".gallery-item");
				if (!targetEl || targetEl === state.draggedElement) return;
				e.preventDefault();
				const rect = targetEl.getBoundingClientRect();
				const dropAfter = e.clientX > rect.left + rect.width / 2;
				if (dropAfter) {
					galleryGrid.insertBefore(state.draggedElement, targetEl.nextSibling);
				} else {
					galleryGrid.insertBefore(state.draggedElement, targetEl);
				}
				targetEl.classList.remove("is-drop-target");
				persistLayout(true);
				showToast("Đã cập nhật thứ tự hiển thị.", "success", 2200);
			}
		});

		galleryGrid.addEventListener("dragstart", (e) => {
			if (!state.reorderEnabled) return;
			const itemEl = e.target.closest(".gallery-item");
			if (!itemEl) return;
			state.draggedElement = itemEl;
			itemEl.classList.add("is-dragging");
			e.dataTransfer.effectAllowed = "move";
			e.dataTransfer.setData("text/plain", itemEl.dataset.itemId || "");
		});

		galleryGrid.addEventListener("dragend", () => {
			if (state.draggedElement) {
				state.draggedElement.classList.remove("is-dragging");
				state.draggedElement = null;
			}
			galleryGrid
				.querySelectorAll(".gallery-item.is-drop-target")
				.forEach((el) => el.classList.remove("is-drop-target"));
		});

		const layoutToggleBtn = document.getElementById("bkLayoutToggleBtn");
		const layoutPanel = document.getElementById("bkLayoutPanel");
		if (layoutToggleBtn && layoutPanel) {
			layoutToggleBtn.addEventListener("click", () => {
				const toggle = () => {
					state.layoutOpen = !state.layoutOpen;
					layoutPanel.classList.toggle("is-open", state.layoutOpen);
					layoutToggleBtn.classList.toggle("is-active", state.layoutOpen);
				};
				if (!state.layoutOpen) {
					runWithAuth(toggle);
				} else {
					toggle();
				}
			});
		}

		document.querySelectorAll("[data-setting-group]").forEach((group) => {
			const key = group.dataset.settingGroup;
			group.addEventListener("click", (e) => {
				const btn = e.target.closest(".bk-seg-btn");
				if (!btn) return;
				const value =
					key === "columns" ? parseInt(btn.dataset.val, 10) : btn.dataset.val;
				applyLayoutSettings({ [key]: value });
			});
		});

		const reorderToggle = document.getElementById("bkReorderToggle");
		if (reorderToggle) {
			reorderToggle.addEventListener("change", () => {
				state.reorderEnabled = reorderToggle.checked;
				galleryGrid.classList.toggle("is-reorder-mode", state.reorderEnabled);
				galleryGrid.classList.toggle("is-edit-mode", state.reorderEnabled);
				getUploadedItemEls().forEach((el) => {
					el.draggable = state.reorderEnabled;
				});
			});
		}

		document.getElementById("bkResetLayoutBtn").addEventListener("click", async () => {
			applyLayoutSettings({ columns: 4, aspectRatio: "4/3", gap: "18" });
			getUploadedItemEls().forEach((el) => {
				el.dataset.span = "1x1";
			});
			await persistLayout(false);
		});

		document.getElementById("bkSaveLayoutBtn").addEventListener("click", () => {
			persistLayout(false);
		});

		document.getElementById("bkReplaceImageBtn").addEventListener("click", () => {
			if (!state.editingItemEl) return;
			replaceFileInput.value = "";
			replaceFileInput.click();
		});

		replaceFileInput.addEventListener("change", () => {
			if (!state.editingItemEl || !replaceFileInput.files || !replaceFileInput.files[0]) {
				return;
			}
			replaceItemImage(state.editingItemEl, replaceFileInput.files[0]);
			replaceFileInput.value = "";
		});

		document.getElementById("bkMovePrevBtn").addEventListener("click", async () => {
			if (!state.editingItemEl) return;
			const prev = state.editingItemEl.previousElementSibling;
			if (prev && prev.classList.contains("gallery-item")) {
				galleryGrid.insertBefore(state.editingItemEl, prev);
				await persistLayout(true);
				showToast("Đã chuyển ảnh lên trước.", "info", 2000);
			}
		});

		document.getElementById("bkMoveNextBtn").addEventListener("click", async () => {
			if (!state.editingItemEl) return;
			const next = state.editingItemEl.nextElementSibling;
			if (next && next.classList.contains("gallery-item")) {
				galleryGrid.insertBefore(next, state.editingItemEl);
				await persistLayout(true);
				showToast("Đã chuyển ảnh ra sau.", "info", 2000);
			}
		});

		document.getElementById("bkDeleteItemBtn").addEventListener("click", async () => {
			if (!state.editingItemEl) return;
			const title =
				state.editingItemEl
					.querySelector(".gallery-item__title")
					?.textContent?.trim() || "ảnh này";
			if (!window.confirm(`Bạn có chắc muốn xoá "${title}"?`)) return;
			const targetEl = state.editingItemEl;
			closeEditItemModal();
			await deleteItem(targetEl);
		});

		document.getElementById("bkEditItemCancel").addEventListener("click", closeEditItemModal);
		document.getElementById("bkEditItemModal").addEventListener("click", (e) => {
			if (e.target.id === "bkEditItemModal") closeEditItemModal();
		});

		document.getElementById("bkEditItemSave").addEventListener("click", async () => {
			if (!state.editingItemEl) return;
			const newTitle = document.getElementById("bkEditItemTitle").value.trim();
			const newCat = document.getElementById("bkEditItemCategory").value;
			const newSpan = document.getElementById("bkEditItemSpan").value;

			state.editingItemEl.dataset.category = newCat;
			state.editingItemEl.dataset.span = newSpan;

			const catNode = state.editingItemEl.querySelector(".gallery-item__cat");
			const titleNode = state.editingItemEl.querySelector(".gallery-item__title");
			const imgNode = state.editingItemEl.querySelector("img");

			if (catNode) catNode.textContent = CATEGORY_MAP[newCat] || newCat;
			if (titleNode && newTitle) titleNode.textContent = newTitle;
			if (imgNode && newTitle) imgNode.alt = newTitle;

			closeEditItemModal();

			const activeBtn = document.querySelector(".filter-btn.is-active");
			if (activeBtn) activeBtn.click();

			await persistLayout(false);
		});

		document.getElementById("bkAuthCancel").addEventListener("click", closeAuthModal);
		document.getElementById("bkAuthModal").addEventListener("click", (e) => {
			if (e.target.id === "bkAuthModal") closeAuthModal();
		});

		async function submitAdminToken() {
			const tokenInput = document.getElementById("bkAuthTokenInput");
			const errEl = document.getElementById("bkAuthError");
			const token = tokenInput.value.trim();
			if (!token) {
				errEl.textContent = "Vui lòng nhập mã quản trị.";
				errEl.classList.add("is-visible");
				return;
			}

			try {
				const res = await fetch(`${API_BASE}/api/gallery/auth`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ token }),
				});
				const data = await res.json();
				if (!res.ok || !data.ok) {
					errEl.textContent = data.error || "Mã quản trị không chính xác.";
					errEl.classList.add("is-visible");
					return;
				}
				state.adminToken = token;
				sessionStorage.setItem(STORAGE_TOKEN_KEY, token);
				const nextAction = state.pendingAuthAction;
				closeAuthModal();
				if (typeof nextAction === "function") {
					nextAction();
				}
			} catch (err) {
				errEl.textContent = "Không thể kết nối tới máy chủ xác thực.";
				errEl.classList.add("is-visible");
			}
		}

		document.getElementById("bkAuthSubmit").addEventListener("click", submitAdminToken);
		document.getElementById("bkAuthTokenInput").addEventListener("keydown", (e) => {
			if (e.key === "Enter") {
				e.preventDefault();
				submitAdminToken();
			}
		});
	}

	// Bootstrap
	injectStudioStyles();
	renderEditableChrome();
	getUploadedItemEls().forEach((el, idx) => ensureCardEditChrome(el, idx));
	bindEvents();
	renderFeaturedShowcase();
	syncInlineSlotsAndEmptyState();
	fetchBackendConfigAndGallery();
})();
