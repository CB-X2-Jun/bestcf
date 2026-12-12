use std::io::Read;
use std::path::Path;
use std::sync::Arc;
use tiny_http::{Header, Response, Server, StatusCode};
use serde::{Deserialize, Serialize};
use tokio::runtime::Runtime;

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

fn main() {
    let port = 0; // 让系统分配空闲端口
    let server = Server::http(("127.0.0.1", port)).unwrap();
    let actual_port = server.server_addr().to_ip().unwrap().port();
    let url = format!("http://127.0.0.1:{}", actual_port);

    // 自动打开浏览器
    let _ = open::that(&url);

    let rt = Runtime::new().unwrap();
    let client = reqwest::Client::builder()
        .danger_accept_invalid_certs(true) // ← 反代域名没证书也能测
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .unwrap();

    for request in server.incoming_requests() {
        let url_path = request.url().to_string();
        let method = request.method().clone();

        // API 路由
        if url_path.starts_with("/api/probe") {
            if let Some(query_str) = url_path.split('?').nth(1) {
                let query: ProbeQuery = serde_urlencoded::from_str(query_str).unwrap();
                let target = format!("https://{}:{}/cdn-cgi/trace", query.host, query.port);
                let start = std::time::Instant::now();

                let result = rt.block_on(async {
                    match client.get(&target).send().await {
                        Ok(resp) => {
                            let latency = start.elapsed().as_millis() as u64;
                            let cf_ray = resp.headers()
                                .get("cf-ray")
                                .and_then(|v| v.to_str().ok())
                                .map(|s| {
                                    s.rsplit('-').next().unwrap_or("").to_uppercase()
                                });
                            let status = resp.status();
                            if status.is_success() {
                                let body = resp.text().await.unwrap_or_default();
                                let colo = body.lines()
                                    .find(|l| l.starts_with("colo="))
                                    .map(|l| l[5..].trim().to_uppercase());
                                ProbeResult {
                                    ok: true,
                                    latency: Some(latency),
                                    colo: colo.or(cf_ray),
                                    error: None,
                                }
                            } else {
                                // 403 但 CORS 可读（少数自加 CORS 的服务器）
                                ProbeResult {
                                    ok: true,
                                    latency: Some(latency),
                                    colo: cf_ray,
                                    error: None,
                                }
                            }
                        }
                        Err(e) => ProbeResult {
                            ok: false,
                            latency: None,
                            colo: None,
                            error: Some(e.to_string()),
                        },
                    }
                });

                let json = serde_json::to_string(&result).unwrap();
                let response = Response::from_string(json)
                    .with_header(Header::from_bytes("Content-Type", "application/json").unwrap());
                request.respond(response).unwrap();
                continue;
            }
        }

        // 静态文件服务（你的 index.html / style.css / app.js 放在 exe 同目录的 `web/` 下）
        let file_path = if url_path == "/" {
            "web/index.html".to_string()
        } else {
            format!("web{}", url_path)
        };

        if Path::new(&file_path).exists() {
            let mut file = std::fs::File::open(&file_path).unwrap();
            let mut buf = Vec::new();
            file.read_to_end(&mut buf).unwrap();
            let mime = match Path::new(&file_path).extension().and_then(|e| e.to_str()) {
                Some("html") => "text/html",
                Some("css") => "text/css",
                Some("js") => "application/javascript",
                _ => "application/octet-stream",
            };
            let response = Response::from_data(buf)
                .with_header(Header::from_bytes("Content-Type", mime).unwrap());
            request.respond(response).unwrap();
        } else {
            request.respond(Response::empty(StatusCode(404))).unwrap();
        }
    }
}
