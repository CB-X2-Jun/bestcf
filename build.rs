fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").unwrap() == "windows" {
        let mut res = winres::WindowsResource::new();
        
        // 兼容 Ubuntu 交叉编译
        if std::env::consts::OS == "linux" {
            res.set_windres_path("x86_64-w64-mingw32-windres");
            res.set_ar_path("x86_64-w64-mingw32-ar");
            // 删掉了之前的 set_gcc_path，因为这玩意根本不存在
        }

        let version = std::env::var("RELEASE_VERSION").unwrap_or_else(|_| "0.1.1".to_string());
        let version_clean = version.trim_start_matches('v');

        res.set("CompanyName", "CB_X2_Jun");
        res.set("FileDescription", "CF 域名在线优选本地版");
        res.set("ProductName", "BestCF Local");
        res.set("ProductVersion", &version_clean);
        res.set("FileVersion", &version_clean);
        res.set("LegalCopyright", "© 2026 CB_X2_Jun. All rights reserved.");
        res.set("OriginalFilename", "bestcf-local.exe");

        res.compile().unwrap();
    }
}
