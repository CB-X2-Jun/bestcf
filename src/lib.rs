use include_dir::{include_dir, Dir};
use jni::objects::JClass;
use jni::sys::{jboolean, jint, JNI_TRUE};
use jni::JNIEnv;
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use std::net::ToSocketAddrs;
use std::path::Path;
use std::sync::Arc;
use tiny_http::{Header, Response, Server, StatusCode};

static STATIC_DIR: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/web");

#[derive(Deserialize)]
struct ProbeQuery {
    host: String,
    port: u16,
}

#[derive(Serialize)]
struct ProbeResult {
    ok: bool,
    latency: Option<u64>,
    colo: Option<String>,
    error: Option<String>,
}

pub fn run_server(bind: &str, port: u16, web_dir: Option<String>, no_open: bool) {
    let server = Server::http((bind, port)).unwrap();
    let open_host = if bind == "0.0.0.0" { "127.0.0.1" } else { bind };
    let url = format!("http://{}:{}", open_host, port);

    if !no_open {
        let _ = open::that(&url);
    }
    println!("Server running at {}", url);

    let client = Client::builder()
        .danger_accept_invalid_certs(true)
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .unwrap();

    let web_dir = Arc::new(web_dir);
    for request in server.incoming_requests() {
        let client = client.clone();
        let web_dir = web_dir.clone();
        std::thread::spawn(move || handle_request(request, client, web_dir.as_deref()));
    }
}

#[no_mangle]
pub extern "system" fn Java_com_cbx2jun_bestcf_MainActivity_startServer(
    _env: JNIEnv,
    _class: JClass,
    port: jint,
) -> jboolean {
    let port = if port <= 0 || port > 65535 { 25880 } else { port as u16 };
    std::thread::spawn(move || {
        run_server("127.0.0.1", port, None, true);
    });
    JNI_TRUE
}

fn handle_request(request: tiny_http::Request, client: Client, web_dir: Option<&str>) {
    let url_path = request.url().to_string();

    if url_path.starts_with("/api/probe") {
        handle_probe(request, &client, &url_path);
        return;
    }

    if url_path.starts_with("/api/domains") {
        handle_domains(request, &client);
        return;
    }

    handle_static(request, &url_path, web_dir);
}

fn handle_probe(request: tiny_http::Request, client: &Client, url_path: &str) {
    let query_str = match url_path.split('?').nth(1) {
        Some(s) => s,
        None => {
            let _ = request.respond(Response::empty(StatusCode(400)));
            return;
        }
    };

    let query: ProbeQuery = match serde_urlencoded::from_str(query_str) {
        Ok(q) => q,
        Err(_) => {
            let _ = request.respond(Response::empty(StatusCode(400)));
            return;
        }
    };

    let mut latency = None;
    let mut colo = None;
    let mut err_msg = String::new();

    let target = format!("https://{}:{}/cdn-cgi/trace", query.host, query.port);
    let start = std::time::Instant::now();

    match client.get(&target).send() {
        Ok(resp) => {
            let l = start.elapsed().as_millis() as u64;
            let cf_ray = resp
                .headers()
                .get("cf-ray")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.rsplit('-').next().unwrap_or("").to_uppercase());

            let is_cf = resp
                .headers()
                .get("server")
                .and_then(|v| v.to_str().ok())
                .map_or(false, |s| s.to_lowercase().contains("cloudflare"));

            if cf_ray.is_some() || is_cf {
                latency = Some(l);
                if resp.status().is_success() {
                    let body = resp.text().unwrap_or_default();
                    let body_colo = body
                        .lines()
                        .find(|line| line.starts_with("colo="))
                        .map(|line| line[5..].trim().to_uppercase());
                    colo = body_colo.or(cf_ray);
                } else {
                    colo = cf_ray;
                }
            } else {
                err_msg = format!("非CF节点 (HTTP {})", resp.status());
            }
        }
        Err(e) => {
            err_msg = format!("直连失败: {}", e);
        }
    }

    if latency.is_none() {
        if let Ok(addrs) = (query.host.as_str(), query.port).to_socket_addrs() {
            for addr in addrs {
                let fallback_client = Client::builder()
                    .danger_accept_invalid_certs(true)
                    .timeout(std::time::Duration::from_secs(3))
                    .resolve("cloudflare.com", addr)
                    .resolve("ipin.io", addr)
                    .resolve("ip.sb", addr)
                    .build()
                    .unwrap();

                let fallbacks = ["cloudflare.com", "ipin.io", "ip.sb"];
                for sni in &fallbacks {
                    let fb_url = format!("https://{}:{}/cdn-cgi/trace", sni, query.port);
                    let fb_start = std::time::Instant::now();

                    if let Ok(resp) = fallback_client.get(&fb_url).send() {
                        let l = fb_start.elapsed().as_millis() as u64;
                        let cf_ray = resp
                            .headers()
                            .get("cf-ray")
                            .and_then(|v| v.to_str().ok())
                            .map(|s| s.rsplit('-').next().unwrap_or("").to_uppercase());

                        if cf_ray.is_some() {
                            latency = Some(l);
                            if resp.status().is_success() {
                                let body = resp.text().unwrap_or_default();
                                let body_colo = body
                                    .lines()
                                    .find(|line| line.starts_with("colo="))
                                    .map(|line| line[5..].trim().to_uppercase());
                                colo = body_colo.or(cf_ray);
                            } else {
                                colo = cf_ray;
                            }
                            break;
                        }
                    }
                }
                if latency.is_some() {
                    break;
                }
            }
        } else {
            err_msg.push_str(" | 无法解析反代 IP");
        }
    }

    let result = if let Some(l) = latency {
        ProbeResult {
            ok: true,
            latency: Some(l),
            colo,
            error: None,
        }
    } else {
        ProbeResult {
            ok: false,
            latency: None,
            colo: None,
            error: Some(format!("{} | 兜底测试失败", err_msg)),
        }
    };

    let json = serde_json::to_string(&result).unwrap();
    let response = Response::from_string(json)
        .with_header(Header::from_bytes("Content-Type", "application/json").unwrap());
    let _ = request.respond(response);
}

fn handle_domains(request: tiny_http::Request, client: &Client) {
    let remote = "https://cb-x2-jun.github.io/bestcf/domains.txt";
    match client.get(remote).send() {
        Ok(resp) if resp.status().is_success() => match resp.text() {
            Ok(text) => {
                let response = Response::from_string(text).with_header(
                    Header::from_bytes("Content-Type", "text/plain; charset=utf-8").unwrap(),
                );
                let _ = request.respond(response);
            }
            Err(_) => { let _ = request.respond(Response::empty(StatusCode(502))); }
        },
        _ => { let _ = request.respond(Response::empty(StatusCode(502))); }
    }
}

fn handle_static(request: tiny_http::Request, url_path: &str, web_dir: Option<&str>) {
    let path_only = url_path.split('?').next().unwrap_or("/");
    let rel = path_only.trim_start_matches('/');
    let rel = if rel.is_empty() { "index.html" } else { rel };

    if rel.contains("..") {
        let _ = request.respond(Response::empty(StatusCode(400)));
        return;
    }

    // 优先外部 web 目录，方便桌面用户改前端
    let disk_base = web_dir.unwrap_or("web");
    let disk_path = Path::new(disk_base).join(rel);
    if disk_path.is_file() {
        if let Ok(buf) = std::fs::read(&disk_path) {
            let mime = mime_for(&disk_path);
            let response = Response::from_data(buf)
                .with_header(Header::from_bytes("Content-Type", mime).unwrap());
            let _ = request.respond(response);
            return;
        }
    }

    // 兜底：内嵌进二进制的 web 资源（Android / 单文件场景）
    if let Some(file) = STATIC_DIR.get_file(rel) {
        let mime = mime_for(Path::new(rel));
        let response = Response::from_data(file.contents().to_vec())
            .with_header(Header::from_bytes("Content-Type", mime).unwrap());
        let _ = request.respond(response);
        return;
    }

    let _ = request.respond(Response::empty(StatusCode(404)));
}

fn mime_for(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("js") => "application/javascript; charset=utf-8",
        Some("png") => "image/png",
        Some("svg") => "image/svg+xml",
        Some("ico") => "image/x-icon",
        _ => "application/octet-stream",
    }
}
