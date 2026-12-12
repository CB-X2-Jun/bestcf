use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::net::ToSocketAddrs;
use std::path::Path;
use tiny_http::{Header, Response, Server, StatusCode};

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
    let port = 25880;
    let server = Server::http(("127.0.0.1", port)).unwrap();
    let url = format!("http://127.0.0.1:{}", port);
    let _ = open::that(&url);
    println!("Server running at {}", url);

    // 构建共享的默认 Client（忽略证书错误）
    let client = Client::builder()
        .danger_accept_invalid_certs(true)
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .unwrap();

    // 多线程处理请求，防止并发阻塞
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

    let mut latency = None;
    let mut colo = None;
    let mut err_msg = String::new();

    // ---------- 阶段一：尝试直连测速 ----------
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
            // 直连大概率因为 SNI 不匹配导致 TLS 握手失败 (反代域名常见)
            err_msg = format!("直连失败: {}", e);
        }
    }

    // ---------- 阶段二：兜底测试（针对纯正反代域名） ----------
    if latency.is_none() {
        // 解析反代域名的 IP
        if let Ok(addrs) = (query.host.as_str(), query.port).to_socket_addrs() {
            for addr in addrs {
                // 构建针对该 IP 的专属 Client，强制绑定常见 CF 域名的 SNI
                let fallback_client = reqwest::blocking::Client::builder()
                    .danger_accept_invalid_certs(true)
                    .timeout(std::time::Duration::from_secs(5))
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
                            break; // 成功获取机房，跳出备选 SNI 循环
                        }
                    }
                }
                if latency.is_some() {
                    break; // 成功获取机房，跳出 IP 循环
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
    // 你可以把这里的 URL 换成你自己的仓库地址
    let remote = "https://cb-x2-jun.github.io/bestcf/domains.txt";
    match client.get(remote).send() {
        Ok(resp) if resp.status().is_success() => match resp.text() {
            Ok(text) => {
                let response = Response::from_string(text).with_header(
                    Header::from_bytes("Content-Type", "text/plain; charset=utf-8").unwrap(),
                );
                let _ = request.respond(response);
            }
            Err(_) => {
                let _ = request.respond(Response::empty(StatusCode(502)));
            }
        },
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
        Some("css") => "text/css; charset=utf-8",
        Some("js") => "application/javascript; charset=utf-8",
        _ => "application/octet-stream",
    };

    let response =
        Response::from_data(buf).with_header(Header::from_bytes("Content-Type", mime).unwrap());
    let _ = request.respond(response);
}
