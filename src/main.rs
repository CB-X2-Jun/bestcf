use std::env;

fn main() {
    let args: Vec<String> = env::args().collect();
    let mut bind = "127.0.0.1".to_string();
    let mut port: u16 = 25880;
    let mut no_open = false;
    let mut web_dir: Option<String> = None;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--no-open" => no_open = true,
            "--bind" => {
                i += 1;
                if i < args.len() { bind = args[i].clone(); }
            }
            "--port" => {
                i += 1;
                if i < args.len() {
                    if let Ok(p) = args[i].parse::<u16>() {
                        port = p;
                    }
                }
            }
            "--web-dir" => {
                i += 1;
                if i < args.len() { web_dir = Some(args[i].clone()); }
            }
            _ => {}
        }
        i += 1;
    }

    bestcf::run_server(&bind, port, web_dir, no_open);
}
