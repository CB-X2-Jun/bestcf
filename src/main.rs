use std::io::Read;
use std::path::Path;
use reqwest::blocking::Client;
use tiny_http::{Header, Response, Server, StatusCode};
use serde::{Deserialize, Serialize};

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
    let server = Server::http(("127.0.0.1", 25880)).unwrap();
    let _ = open::that("http://127.0.0.1:25880");

    let client = Client::builder()
        .danger_accept_invalid_certs(true)  // 反代域名没证书也能测
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .unwrap();

    // 关键：每个请求丢进独立线程，不再串行阻塞
    for request in server.incoming_requests() {
        let client = client.clone();
        std::thread::spawn(move || handle_request(request, client));
    }
}

fn handle_request(request: tiny_http::Request, client: Client) {
    let url_path = request.url().to_string();

    if url_path.starts_with("/api/probe") {
        handle_probe(request, &client, &url_path);
        return;
    }

    if url_path.starts_with("/api/domains") {
        handle_domains(request, &client);
        return;
    }

    handle_static(request, &url_path);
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

    let target = format!("https://{}:{}/cdn-cgi/trace", query.host, query.port);
    let start = std::time::Instant::now();

    let result = match client.get(&target).send() {
        Ok(resp) => {
            let latency = start.elapsed().as_millis() as u64;
            let cf_ray = resp.headers()
                .get("cf-ray")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.rsplit('-').next().unwrap_or("").to_uppercase());
            let status = resp.status();

            if status.is_success() {
                let body = resp.text().unwrap_or_default();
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
                // 403 但 CF-RAY 可读（第三方优选 / 有证书的反代）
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
    };

    let json = serde_json::to_string(&result).unwrap();
    let response = Response::from_string(json)
        .with_header(Header::from_bytes("Content-Type", "application/json").unwrap());
    let _ = request.respond(response);
}

fn handle_domains(request: tiny_http::Request, client: &Client) {
    let remote = "https://cb-x2-jun.github.io/bestcf/domains.txt";
    match client.get(remote).send() {
        Ok(resp) if resp.status().is_success() => {
            match resp.text() {
                Ok(text) => {
                    let response = Response::from_string(text)
                        .with_header(Header::from_bytes(
                            "Content-Type",
                            "text/plain; charset=utf-8",
                        ).unwrap());
                    let _ = request.respond(response);
                }
                Err(_) => {
                    let _ = request.respond(Response::empty(StatusCode(502)));
                }
            }
        }
        _ => {
            let _ = request.respond(Response::empty(StatusCode(502)));
        }
    }
}

fn handle_static(request: tiny_http::Request, url_path: &str) {
    let path_only = url_path.split('?').next().unwrap_or("/");
    let file_path = if path_only == "/" {
        "web/index.html".to_string()
    } else {
        format!("web{}", path_only)
    };

    if !Path::new(&file_path).exists() {
        let _ = request.respond(Response::empty(StatusCode(404)));
        return;
    }

    let mut file = match std::fs::File::open(&file_path) {
        Ok(f) => f,
        Err(_) => {
            let _ = request.respond(Response::empty(StatusCode(500)));
            return;
        }
    };

    let mut buf = Vec::new();
    if file.read_to_end(&mut buf).is_err() {
        let _ = request.respond(Response::empty(StatusCode(500)));
        return;
    }

    let mime = match Path::new(&file_path).extension().and_then(|e| e.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("css")  => "text/css; charset=utf-8",
        Some("js")   => "application/javascript; charset=utf-8",
        _            => "application/octet-stream",
    };

    let response = Response::from_data(buf)
        .with_header(Header::from_bytes("Content-Type", mime).unwrap());
    let _ = request.respond(response);
}
