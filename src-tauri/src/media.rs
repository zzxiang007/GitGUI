use crate::git::read_preview_file;
use crate::state::get_current_repo;
use std::borrow::Cow;
use tauri::http::{Request, Response, StatusCode};

fn mime_for_path(path: &str) -> Option<&'static str> {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let dot = name.rfind('.')?;
    let ext = name[dot..].to_ascii_lowercase();
    Some(match ext.as_str() {
        ".png" => "image/png",
        ".jpg" | ".jpeg" => "image/jpeg",
        ".gif" => "image/gif",
        ".webp" => "image/webp",
        ".bmp" => "image/bmp",
        ".ico" => "image/x-icon",
        ".svg" => "image/svg+xml",
        ".avif" => "image/avif",
        ".pdf" => "application/pdf",
        ".mp3" => "audio/mpeg",
        ".wav" => "audio/wav",
        ".ogg" => "audio/ogg",
        ".m4a" => "audio/mp4",
        ".aac" => "audio/aac",
        ".flac" => "audio/flac",
        ".mp4" => "video/mp4",
        ".webm" => "video/webm",
        ".mov" => "video/quicktime",
        ".m4v" => "video/x-m4v",
        ".ogv" => "video/ogg",
        _ => return None,
    })
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode(s: &str) -> Result<String, ()> {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err(());
            }
            let hi = hex_val(bytes[i + 1]).ok_or(())?;
            let lo = hex_val(bytes[i + 2]).ok_or(())?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| ())
}

fn simple_response(status: StatusCode, mime: &'static str, body: &'static [u8]) -> Response<Cow<'static, [u8]>> {
    cors_headers(Response::builder())
        .status(status)
        .header("Content-Type", mime)
        .header("Cache-Control", "no-store")
        .header("Content-Length", body.len().to_string())
        .body(Cow::Borrowed(body))
        .unwrap()
}

fn parse_range(header: &str, len: usize) -> Option<(usize, usize)> {
    let spec = header.trim().strip_prefix("bytes=")?;
    if len == 0 {
        return None;
    }
    let first = spec.split(',').next()?.trim();
    let (start_s, end_s) = first.split_once('-')?;
    if start_s.is_empty() {
        let suffix: usize = end_s.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = len.saturating_sub(suffix);
        return Some((start, len - 1));
    }
    let start: usize = start_s.parse().ok()?;
    if start >= len {
        return None;
    }
    let end = if end_s.is_empty() {
        len - 1
    } else {
        end_s.parse::<usize>().ok()?.min(len - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

fn cors_headers(mut builder: tauri::http::response::Builder) -> tauri::http::response::Builder {
    builder = builder
        .header("Access-Control-Allow-Origin", "*")
        .header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
        .header("Access-Control-Allow-Headers", "Range, Content-Type")
        .header("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges");
    builder
}

pub fn handle(request: &Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    if request.method() == "OPTIONS" {
        return cors_headers(Response::builder())
            .status(StatusCode::NO_CONTENT)
            .header("Access-Control-Max-Age", "86400")
            .header("Content-Length", "0")
            .body(Cow::Borrowed(b"" as &'static [u8]))
            .unwrap();
    }
    let Some(repo) = get_current_repo() else {
        return simple_response(StatusCode::NOT_FOUND, "text/plain", b"Not found");
    };
    let uri = request.uri();
    let path = uri.path();
    let stripped = if let Some(rest) = path.strip_prefix("/media/") {
        rest
    } else if let Some(rest) = path.strip_prefix("media/") {
        rest
    } else {
        path.trim_start_matches('/')
    };
    let parts: Vec<&str> = stripped.split('/').collect();
    let Some(mode) = parts.first().copied() else {
        return simple_response(StatusCode::NOT_FOUND, "text/plain", b"Not found");
    };
    let mut hash: Option<String> = None;
    let raw_path: String = if mode == "commit" {
        let h = match percent_decode(parts.get(1).copied().unwrap_or("")) {
            Ok(v) => v,
            Err(_) => return simple_response(StatusCode::BAD_REQUEST, "text/plain", b"Bad request"),
        };
        if h.is_empty() {
            return simple_response(StatusCode::NOT_FOUND, "text/plain", b"Not found");
        }
        hash = Some(h);
        parts.iter().skip(2).copied().collect::<Vec<_>>().join("/")
    } else if mode == "work" {
        parts.iter().skip(1).copied().collect::<Vec<_>>().join("/")
    } else {
        return simple_response(StatusCode::NOT_FOUND, "text/plain", b"Not found");
    };
    let rel_path = match percent_decode(&raw_path) {
        Ok(v) => v,
        Err(_) => return simple_response(StatusCode::BAD_REQUEST, "text/plain", b"Bad request"),
    };
    if rel_path.is_empty() {
        return simple_response(StatusCode::NOT_FOUND, "text/plain", b"Not found");
    }
    let Some(mime) = mime_for_path(&rel_path) else {
        return simple_response(StatusCode::UNSUPPORTED_MEDIA_TYPE, "text/plain", b"Unsupported");
    };
    let staged = uri
        .query()
        .map(|q| q.split('&').any(|kv| kv == "staged=1"))
        .unwrap_or(false);
    let Some(buf) = read_preview_file(&repo, &rel_path, staged, hash.as_deref()) else {
        return simple_response(StatusCode::NOT_FOUND, "text/plain", b"Not found");
    };
    let total = buf.len();
    if let Some(range_hdr) = request.headers().get("range").and_then(|v| v.to_str().ok()) {
        if let Some((start, end)) = parse_range(range_hdr, total) {
            let slice = buf[start..=end].to_vec();
            return cors_headers(Response::builder())
                .status(StatusCode::PARTIAL_CONTENT)
                .header("Content-Type", mime)
                .header("Cache-Control", "no-store")
                .header("Accept-Ranges", "bytes")
                .header("Content-Range", format!("bytes {}-{}/{}", start, end, total))
                .header("Content-Length", slice.len().to_string())
                .body(Cow::Owned(slice))
                .unwrap();
        }
    }
    cors_headers(Response::builder())
        .status(StatusCode::OK)
        .header("Content-Type", mime)
        .header("Cache-Control", "no-store")
        .header("Accept-Ranges", "bytes")
        .header("Content-Length", total.to_string())
        .body(Cow::Owned(buf))
        .unwrap()
}